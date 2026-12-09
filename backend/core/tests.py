from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

from django.test import override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from .models import User, Material, MaterialLock, MaterialVoucher, MpesaPayment


class JengaPoleApiTests(APITestCase):
    def setUp(self):
        self.manager = User.objects.create_user(
            username='store1',
            email='store1@example.com',
            password='password123',
            role=User.Role.STORE_MANAGER,
            phone_number='254711000111',
            hardware_name='Kisii Builders Hardware',
        )
        self.other_manager = User.objects.create_user(
            username='store2',
            email='store2@example.com',
            password='password123',
            role=User.Role.STORE_MANAGER,
            phone_number='254711000222',
            hardware_name='Nakuru Hardware',
        )
        self.builder = User.objects.create_user(
            username='builder1',
            email='builder1@example.com',
            password='password123',
            role=User.Role.BUILDER,
            phone_number='254722000333',
            first_name='Mary',
            last_name='Nyarangi',
        )
        self.cement = Material.objects.create(
            store_manager=self.manager,
            name='Simba Cement 50kg',
            category=Material.Category.CEMENT,
            unit='Bags',
            unit_price=Decimal('800.00'),
            stock_quantity=Decimal('100.00'),
            low_stock_threshold=Decimal('20.00'),
            is_active=True,
        )

    def test_register_and_duplicate_email_rejected(self):
        res = self.client.post(
            reverse('auth-register'),
            {
                'username': 'newbuilder',
                'email': 'NewBuilder@Example.com',
                'password': 'password123',
                'role': User.Role.BUILDER,
                'phone_number': '0712345678',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data['user']['phone_number'], '254712345678')
        self.assertIn('access', res.data)

        dup = self.client.post(
            reverse('auth-register'),
            {
                'username': 'another',
                'email': 'newbuilder@example.com',
                'password': 'password123',
                'role': User.Role.BUILDER,
            },
            format='json',
        )
        self.assertEqual(dup.status_code, status.HTTP_400_BAD_REQUEST)

    def test_store_manager_registration_requires_hardware_name(self):
        res = self.client.post(
            reverse('auth-register'),
            {
                'username': 'mgr_no_name',
                'email': 'mgr_no_name@example.com',
                'password': 'password123',
                'role': User.Role.STORE_MANAGER,
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('hardware_name', res.data)

    def test_login_by_email_and_username_and_profile_update(self):
        res_email = self.client.post(
            reverse('auth-login'),
            {'email': 'BUILDER1@EXAMPLE.COM', 'password': 'password123'},
            format='json',
        )
        self.assertEqual(res_email.status_code, status.HTTP_200_OK)

        res_user = self.client.post(
            reverse('auth-login'),
            {'username': 'builder1', 'password': 'password123'},
            format='json',
        )
        self.assertEqual(res_user.status_code, status.HTTP_200_OK)

        self.client.force_authenticate(self.builder)
        patch_res = self.client.patch(
            reverse('auth-me'),
            {'phone_number': '0799888777'},
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['phone_number'], '254799888777')

    def test_role_isolation_on_materials(self):
        self.client.force_authenticate(self.builder)
        res = self.client.post(
            '/api/materials/',
            {
                'name': 'Unauthorized Steel',
                'category': 'Steel',
                'unit': 'Bars',
                'unit_price': '950.00',
                'stock_quantity': '50.00',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(self.other_manager)
        other_list = self.client.get('/api/materials/')
        self.assertEqual(other_list.status_code, status.HTTP_200_OK)
        self.assertEqual(len(other_list.data), 0)

    def test_escrow_goal_upsert_and_mpesa_simulated_topup(self):
        self.client.force_authenticate(self.builder)
        goal_res = self.client.post(
            '/api/escrow-locks/',
            {'material': self.cement.id, 'target_qty': '80.00'},
            format='json',
        )
        self.assertEqual(goal_res.status_code, status.HTTP_201_CREATED)

        # Upsert existing goal
        upsert_res = self.client.post(
            '/api/escrow-locks/',
            {'material': self.cement.id, 'target_qty': '100.00'},
            format='json',
        )
        self.assertEqual(upsert_res.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(upsert_res.data['target_qty']), Decimal('100.00'))

        # Simulated top-up (Ksh 2000 -> 2.50 bags)
        with override_settings(MPESA_SIMULATION_MODE=True):
            topup_res = self.client.post(
                reverse('mpesa-topup'),
                {
                    'material': self.cement.id,
                    'phone_number': '0722000333',
                    'amount': '2000',
                    'simulate': True,
                },
                format='json',
            )
        self.assertEqual(topup_res.status_code, status.HTTP_201_CREATED)
        lock = MaterialLock.objects.get(builder=self.builder, material=self.cement)
        self.assertEqual(lock.paid_qty, Decimal('2.50'))
        self.assertEqual(lock.target_qty, Decimal('100.00'))

    @override_settings(MPESA_SIMULATION_MODE=False, MPESA_CALLBACK_SECRET='secret123')
    @patch('core.views.trigger_stk_push')
    @patch('core.views.query_stk_status')
    def test_live_stk_push_callback_idempotency_and_stk_query(self, mock_query, mock_stk):
        mock_stk.return_value = {
            'ResponseCode': '0',
            'CheckoutRequestID': 'ws_CO_TEST_001',
            'CustomerMessage': 'Success. Request accepted for processing',
        }
        self.client.force_authenticate(self.builder)

        res = self.client.post(
            reverse('mpesa-topup'),
            {
                'material': self.cement.id,
                'phone_number': '0722000333',
                'amount': '1600',
                'simulate': True,  # ignored when MPESA_SIMULATION_MODE=False
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        payment_id = res.data['payment']['id']
        self.assertEqual(res.data['payment']['status'], MpesaPayment.Status.PENDING)
        mock_stk.assert_called_once()
        self.assertEqual(mock_stk.call_args.kwargs['account_ref'], 'JengaEscrow')
        self.assertFalse(
            MaterialLock.objects.filter(builder=self.builder, material=self.cement).exists()
        )

        # Before PIN is entered, Daraja returns 500.001.1001 (processing): deposit MUST stay PENDING
        mock_query.return_value = {'requestId': 'ws_CO_TEST_001', 'errorCode': '500.001.1001', 'errorMessage': ''}
        pending_check = self.client.get(reverse('mpesa-status', args=[payment_id]))
        self.assertEqual(pending_check.status_code, status.HTTP_200_OK)
        self.assertEqual(pending_check.data['payment']['status'], MpesaPayment.Status.PENDING)
        self.assertFalse(
            MaterialLock.objects.filter(builder=self.builder, material=self.cement).exists()
        )

        # Reject unauthorized callback without token
        bad_cb = self.client.post(
            reverse('mpesa-callback'),
            {'Body': {'stkCallback': {'CheckoutRequestID': 'ws_CO_TEST_001', 'ResultCode': 0}}},
            format='json',
        )
        self.assertEqual(bad_cb.status_code, status.HTTP_403_FORBIDDEN)

        # Valid callback credits escrow once
        cb_payload = {
            'Body': {
                'stkCallback': {
                    'CheckoutRequestID': 'ws_CO_TEST_001',
                    'ResultCode': 0,
                    'ResultDesc': 'The service request is processed successfully.',
                    'CallbackMetadata': {
                        'Item': [{'Name': 'MpesaReceiptNumber', 'Value': 'UC12345678'}]
                    },
                }
            }
        }
        cb_url = f"{reverse('mpesa-callback')}?token=secret123"
        cb1 = self.client.post(cb_url, cb_payload, format='json')
        cb2 = self.client.post(cb_url, cb_payload, format='json')
        self.assertEqual(cb1.status_code, status.HTTP_200_OK)
        self.assertEqual(cb2.status_code, status.HTTP_200_OK)

        lock = MaterialLock.objects.get(builder=self.builder, material=self.cement)
        self.assertEqual(lock.paid_qty, Decimal('2.00'))

        # Also test STK Query resolving another pending payment
        pending_payment = MpesaPayment.objects.create(
            builder=self.builder,
            material=self.cement,
            phone_number='254722000333',
            amount=Decimal('800.00'),
            units_locked=Decimal('1.00'),
            checkout_request_id='ws_CO_TEST_002',
            status=MpesaPayment.Status.PENDING,
        )
        mock_query.return_value = {'ResponseCode': '0', 'ResultCode': '0', 'ResultDesc': 'Confirmed'}
        status_res = self.client.get(
            f"{reverse('mpesa-status', args=[pending_payment.id])}?check_daraja=1"
        )
        self.assertEqual(status_res.status_code, status.HTTP_200_OK)
        self.assertEqual(status_res.data['payment']['status'], MpesaPayment.Status.COMPLETED)
        lock.refresh_from_db()
        self.assertEqual(lock.paid_qty, Decimal('3.00'))

    def test_voucher_reservation_cancel_and_pin_preview_dispatch(self):
        lock = MaterialLock.objects.create(
            builder=self.builder,
            material=self.cement,
            target_qty=Decimal('10.00'),
            paid_qty=Decimal('5.00'),
        )
        tomorrow = (timezone.localdate() + timedelta(days=1)).isoformat()

        self.client.force_authenticate(self.builder)
        v1 = self.client.post(
            '/api/vouchers/',
            {
                'lock': lock.id,
                'quantity': '3',
                'fundi_name': 'Fundi Peter',
                'pickup_date': tomorrow,
            },
            format='json',
        )
        self.assertEqual(v1.status_code, status.HTTP_201_CREATED)
        pin1 = v1.data['pin']

        # Over-reserving beyond uncollected_qty (2 remaining) must fail
        v_over = self.client.post(
            '/api/vouchers/',
            {
                'lock': lock.id,
                'quantity': '3',
                'fundi_name': 'Fundi John',
                'pickup_date': tomorrow,
            },
            format='json',
        )
        self.assertEqual(v_over.status_code, status.HTTP_400_BAD_REQUEST)

        # Cancel v1 returns units to uncollected_qty
        cancel_res = self.client.post(f"/api/vouchers/{v1.data['id']}/cancel/")
        self.assertEqual(cancel_res.status_code, status.HTTP_200_OK)
        self.assertEqual(cancel_res.data['status'], MaterialVoucher.Status.CANCELLED)
        lock.refresh_from_db()
        self.assertEqual(lock.uncollected_qty, Decimal('5.00'))

        # Create another voucher and redeem as Store Manager
        v2 = self.client.post(
            '/api/vouchers/',
            {
                'lock': lock.id,
                'quantity': '4',
                'fundi_name': 'Fundi Grace',
                'pickup_date': tomorrow,
            },
            format='json',
        )
        self.assertEqual(v2.status_code, status.HTTP_201_CREATED)
        pin2 = v2.data['pin']

        self.client.force_authenticate(self.manager)
        preview = self.client.get(f"{reverse('dispatch-pin')}?pin={pin2}")
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertTrue(preview.data['can_dispatch'])
        self.assertEqual(preview.data['fundi_name'], 'Fundi Grace')

        # Cancelled PIN cannot be dispatched
        redeem_cancelled = self.client.post(
            reverse('dispatch-pin'), {'pin': pin1}, format='json'
        )
        self.assertEqual(redeem_cancelled.status_code, status.HTTP_400_BAD_REQUEST)

        # Redeem valid PIN
        redeem = self.client.post(
            reverse('dispatch-pin'), {'pin': pin2}, format='json'
        )
        self.assertEqual(redeem.status_code, status.HTTP_200_OK)
        self.cement.refresh_from_db()
        lock.refresh_from_db()
        self.assertEqual(self.cement.stock_quantity, Decimal('96.00'))
        self.assertEqual(lock.collected_qty, Decimal('4.00'))
        self.assertEqual(lock.uncollected_qty, Decimal('1.00'))

        # Deleting a material with locks returns 400 instead of 500 ProtectedError
        del_res = self.client.delete(f'/api/materials/{self.cement.id}/')
        self.assertEqual(del_res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_api_root_and_mpesa_callback_get_ready(self):
        root_res = self.client.get(reverse('service-root'))
        self.assertEqual(root_res.status_code, status.HTTP_200_OK)
        self.assertEqual(root_res.data['status'], 'ok')

        cb_get = self.client.get(reverse('mpesa-callback'))
        self.assertEqual(cb_get.status_code, status.HTTP_200_OK)
        self.assertEqual(cb_get.data['status'], 'ready')

    def test_extended_categories_and_units(self):
        self.client.force_authenticate(self.manager)
        res = self.client.post(
            '/api/materials/',
            {
                'name': 'PPR Pipe 25mm',
                'category': 'Plumbing',
                'unit': 'Pieces',
                'unit_price': '450.00',
                'stock_quantity': '60.00',
            },
            format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data['category'], 'Plumbing')
        self.assertEqual(res.data['unit'], 'Pieces')

        self.client.force_authenticate(user=None)
        filtered = self.client.get('/api/materials/?category=Plumbing')
        self.assertEqual(filtered.status_code, status.HTTP_200_OK)
        self.assertEqual(len(filtered.data), 1)
        self.assertEqual(filtered.data[0]['name'], 'PPR Pipe 25mm')
