from decimal import Decimal, InvalidOperation, ROUND_DOWN
import hmac
import uuid

from django.conf import settings
from django.contrib.auth import authenticate
from django.db import transaction
from django.db.models import Q, ProtectedError
from django.utils import timezone

from rest_framework import viewsets, permissions, status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from rest_framework.response import Response
from rest_framework.views import APIView

from rest_framework_simplejwt.tokens import RefreshToken

from .models import (
    User,
    Material,
    MaterialLock,
    MaterialVoucher,
    MpesaPayment,
)
from .permissions import IsStoreManager, IsBuilder
from .serializers import (
    UserProfileSerializer,
    UserProfileUpdateSerializer,
    RegisterSerializer,
    MaterialSerializer,
    MaterialLockSerializer,
    MaterialVoucherSerializer,
    MpesaPaymentSerializer,
)
from .mpesa import trigger_stk_push, query_stk_status, format_kenyan_phone


def calculate_material_units(amount, unit_price):
    """
    Calculate material units to two decimal places.

    ROUND_DOWN prevents the system from crediting more material
    than the amount paid can purchase.
    """
    amount = Decimal(str(amount))
    unit_price = Decimal(str(unit_price))

    if amount <= 0 or unit_price <= 0:
        raise ValueError("Amount and unit price must be positive.")

    return (amount / unit_price).quantize(
        Decimal('0.01'),
        rounding=ROUND_DOWN
    )


class ApiRootView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        return Response({
            'service': 'JengaPole API',
            'status': 'ok',
            'endpoints': {
                'materials': '/api/materials/',
                'mpesa_config': '/api/mpesa/config/',
                'mpesa_callback': '/api/mpesa/callback/',
                'auth_login': '/api/auth/login/',
                'auth_register': '/api/auth/register/',
                'admin': '/admin/',
            },
        })


class RegisterView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        refresh = RefreshToken.for_user(user)

        return Response(
            {
                'access': str(refresh.access_token),
                'refresh': str(refresh),
                'user': UserProfileSerializer(user).data,
            },
            status=status.HTTP_201_CREATED
        )


class RoleLoginView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        identifier = str(
            request.data.get('email')
            or request.data.get('username')
            or ''
        ).strip()
        password = request.data.get('password') or ''

        if not identifier or not password:
            return Response(
                {'error': 'Email/username and password are required.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        user = authenticate(username=identifier, password=password)

        # Fallback to email lookup (supporting legacy rows that may share an email)
        if not user:
            candidates = User.objects.filter(email__iexact=identifier).order_by('id')
            for candidate in candidates:
                matched = authenticate(username=candidate.username, password=password)
                if matched:
                    user = matched
                    break

        if not user:
            return Response(
                {'error': 'Invalid email/username or password.'},
                status=status.HTTP_401_UNAUTHORIZED
            )

        refresh = RefreshToken.for_user(user)

        return Response(
            {
                'access': str(refresh.access_token),
                'refresh': str(refresh),
                'user': UserProfileSerializer(user).data,
            },
            status=status.HTTP_200_OK
        )


class MeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        return Response(UserProfileSerializer(request.user).data)

    def patch(self, request):
        serializer = UserProfileUpdateSerializer(
            request.user,
            data=request.data,
            partial=True,
        )
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(UserProfileSerializer(request.user).data)


class MaterialViewSet(viewsets.ModelViewSet):
    serializer_class = MaterialSerializer
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get_queryset(self):
        user = self.request.user
        qs = Material.objects.select_related('store_manager')

        if user.is_authenticated and user.role == User.Role.STORE_MANAGER:
            qs = qs.filter(store_manager=user).order_by('-updated_at')
        else:
            qs = qs.filter(is_active=True).order_by('-created_at')

        category = self.request.query_params.get('category')
        if category and category.lower() != 'all':
            qs = qs.filter(category__iexact=category)

        search = self.request.query_params.get('search')
        if search:
            qs = qs.filter(
                Q(name__icontains=search)
                | Q(category__icontains=search)
                | Q(store_manager__hardware_name__icontains=search)
            )

        return qs

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [permissions.AllowAny()]
        return [IsStoreManager()]

    def perform_create(self, serializer):
        serializer.save(
            store_manager=self.request.user,
            is_active=True
        )

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        try:
            self.perform_destroy(instance)
        except ProtectedError:
            return Response(
                {
                    'error': (
                        'Cannot delete this material because builders already have '
                        'escrow locks or payment records for it. Deactivate it instead.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(
        detail=True,
        methods=['patch'],
        permission_classes=[IsStoreManager]
    )
    def update_inventory(self, request, pk=None):
        material = self.get_object()
        serializer = self.get_serializer(
            material,
            data=request.data,
            partial=True
        )
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data, status=status.HTTP_200_OK)


class BuilderEscrowViewSet(viewsets.ModelViewSet):
    serializer_class = MaterialLockSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [permissions.IsAuthenticated()]
        return [IsBuilder()]

    def get_queryset(self):
        user = self.request.user

        if user.role == User.Role.BUILDER:
            return MaterialLock.objects.filter(
                builder=user
            ).select_related('material', 'material__store_manager').order_by('-updated_at')

        if user.role == User.Role.STORE_MANAGER:
            return MaterialLock.objects.filter(
                material__store_manager=user
            ).select_related('material', 'material__store_manager', 'builder').order_by('-updated_at')

        return MaterialLock.objects.none()

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        material = serializer.validated_data['material']
        target_qty = serializer.validated_data.get('target_qty', Decimal('50.00'))

        if not material.is_active:
            return Response(
                {'error': 'This material is currently inactive.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            lock, created = MaterialLock.objects.get_or_create(
                builder=request.user,
                material=material,
                defaults={'target_qty': target_qty},
            )
            if not created:
                lock.target_qty = target_qty
                lock.save(update_fields=['target_qty', 'updated_at'])

        out = self.get_serializer(lock)
        return Response(
            out.data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class MaterialVoucherViewSet(viewsets.ModelViewSet):
    serializer_class = MaterialVoucherSerializer

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [permissions.IsAuthenticated()]
        return [IsBuilder()]

    def get_queryset(self):
        user = self.request.user

        if user.role == User.Role.BUILDER:
            return MaterialVoucher.objects.filter(
                lock__builder=user
            ).select_related(
                'lock__material',
                'lock__material__store_manager',
                'lock__builder'
            ).order_by('-created_at')

        if user.role == User.Role.STORE_MANAGER:
            return MaterialVoucher.objects.filter(
                lock__material__store_manager=user
            ).select_related(
                'lock__material',
                'lock__material__store_manager',
                'lock__builder'
            ).order_by('-created_at')

        return MaterialVoucher.objects.none()

    def perform_create(self, serializer):
        """
        Lock the Builder's escrow record while creating a voucher.

        This prevents simultaneous voucher requests from exceeding
        the Builder's available paid quantity.
        """
        with transaction.atomic():
            lock_id = serializer.validated_data['lock'].pk
            lock = MaterialLock.objects.select_for_update().get(pk=lock_id)

            if lock.builder_id != self.request.user.id:
                raise ValidationError(
                    "You cannot create a voucher for another Builder's escrow."
                )

            quantity = serializer.validated_data['quantity']

            if quantity <= Decimal('0.00'):
                raise ValidationError({
                    'quantity': 'Quantity must be greater than zero.'
                })

            if quantity > lock.uncollected_qty:
                raise ValidationError({
                    'quantity': (
                        f'Only {lock.uncollected_qty} '
                        f'{lock.material.unit} available to collect.'
                    )
                })

            serializer.save(lock=lock)

    @action(detail=True, methods=['post'], permission_classes=[IsBuilder])
    def cancel(self, request, pk=None):
        """Cancel an ACTIVE pickup voucher, returning reserved units to uncollected escrow."""
        with transaction.atomic():
            voucher = (
                MaterialVoucher.objects
                .select_for_update()
                .select_related('lock__material', 'lock__builder')
                .filter(pk=pk, lock__builder=request.user)
                .first()
            )
            if not voucher:
                return Response(
                    {'error': 'Pickup voucher not found.'},
                    status=status.HTTP_404_NOT_FOUND,
                )

            if voucher.status != MaterialVoucher.Status.ACTIVE:
                return Response(
                    {
                        'error': (
                            f'Cannot cancel a voucher that is already '
                            f'{voucher.status.lower()}.'
                        )
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

            voucher.status = MaterialVoucher.Status.CANCELLED
            voucher.save(update_fields=['status'])

        return Response(self.get_serializer(voucher).data, status=status.HTTP_200_OK)


class RedeemPickupPinView(APIView):
    permission_classes = [IsStoreManager]

    def get(self, request):
        """Preview voucher details for a 6-digit Pickup PIN before dispatching."""
        pin = str(request.query_params.get('pin', '')).strip()
        if len(pin) != 6 or not pin.isdigit():
            return Response(
                {'error': 'Please provide a valid 6-digit Pickup PIN.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        voucher = (
            MaterialVoucher.objects
            .select_related('lock__material', 'lock__builder')
            .filter(pin=pin, lock__material__store_manager=request.user)
            .first()
        )
        if not voucher:
            return Response(
                {'error': f'No pickup voucher found for PIN {pin}.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        lock = voucher.lock
        material = lock.material
        quantity = Decimal(str(voucher.quantity))
        has_paid = lock.collected_qty + quantity <= lock.paid_qty
        has_stock = material.stock_quantity >= quantity

        reason = ''
        if voucher.status != MaterialVoucher.Status.ACTIVE:
            reason = f'PIN {pin} has already been {voucher.status.lower()}.'
        elif not has_paid:
            reason = 'Dispatch exceeds the Builder paid quantity.'
        elif not has_stock:
            reason = (
                f'Insufficient stock for {material.name}. '
                f'Available: {material.stock_quantity} {material.unit}.'
            )

        return Response({
            'pin': voucher.pin,
            'status': voucher.status,
            'material': material.name,
            'material_id': material.id,
            'unit': material.unit,
            'quantity': str(quantity),
            'unit_price': str(material.unit_price),
            'payout_estimate_ksh': str(quantity * material.unit_price),
            'fundi_name': voucher.fundi_name,
            'builder_name': lock.builder.get_full_name() or lock.builder.username,
            'pickup_date': str(voucher.pickup_date),
            'available_store_stock': str(material.stock_quantity),
            'can_dispatch': voucher.status == MaterialVoucher.Status.ACTIVE and has_paid and has_stock,
            'reason': reason,
        })

    def post(self, request):
        pin = str(request.data.get('pin', '')).strip()

        if len(pin) != 6 or not pin.isdigit():
            return Response(
                {'error': 'Please provide a valid 6-digit Pickup PIN.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            with transaction.atomic():
                voucher = (
                    MaterialVoucher.objects
                    .select_for_update()
                    .select_related('lock__builder')
                    .get(
                        pin=pin,
                        lock__material__store_manager=request.user
                    )
                )

                if voucher.status != MaterialVoucher.Status.ACTIVE:
                    return Response(
                        {
                            'error': (
                                f'PIN {pin} has already been '
                                f'{voucher.status.lower()}.'
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST
                    )

                lock = (
                    MaterialLock.objects
                    .select_for_update()
                    .get(pk=voucher.lock_id)
                )

                material = (
                    Material.objects
                    .select_for_update()
                    .get(pk=lock.material_id)
                )

                quantity = Decimal(str(voucher.quantity))

                if quantity <= Decimal('0.00'):
                    return Response(
                        {'error': 'Invalid dispatch quantity.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                if lock.collected_qty + quantity > lock.paid_qty:
                    return Response(
                        {'error': 'Dispatch exceeds the Builder paid quantity.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                if material.stock_quantity < quantity:
                    return Response(
                        {
                            'error': (
                                f'Insufficient stock for {material.name}. '
                                f'Available: {material.stock_quantity} '
                                f'{material.unit}.'
                            )
                        },
                        status=status.HTTP_409_CONFLICT
                    )

                material.stock_quantity -= quantity
                material.save(update_fields=['stock_quantity', 'updated_at'])

                lock.collected_qty += quantity
                lock.save(update_fields=['collected_qty', 'updated_at'])

                voucher.status = MaterialVoucher.Status.REDEEMED
                voucher.redeemed_at = timezone.now()
                voucher.save(update_fields=['status', 'redeemed_at'])

                payout_estimate = quantity * material.unit_price

                return Response(
                    {
                        'message': (
                            f'Dispatched {quantity} {material.unit} of '
                            f'{material.name} to {voucher.fundi_name}.'
                        ),
                        'voucher_id': voucher.id,
                        'material': material.name,
                        'unit': material.unit,
                        'dispatched_qty': str(quantity),
                        'fundi_name': voucher.fundi_name,
                        'builder_name': (
                            lock.builder.get_full_name() or lock.builder.username
                        ),
                        'remaining_store_stock': str(material.stock_quantity),
                        'payout_estimate_ksh': str(payout_estimate),
                        'pin_status': voucher.status,
                        'redeemed_at': voucher.redeemed_at,
                    },
                    status=status.HTTP_200_OK
                )

        except MaterialVoucher.DoesNotExist:
            return Response(
                {'error': f'No pickup voucher found for PIN {pin}.'},
                status=status.HTTP_404_NOT_FOUND
            )


def credit_builder_material_lock(payment: MpesaPayment):
    """
    Credit the Builder's escrow after a successful payment.

    Uses Decimal quantities and locks the escrow record to
    avoid concurrent updates overwriting each other.
    """
    units = Decimal(str(payment.units_locked))

    if units <= Decimal('0.00'):
        raise ValueError("Payment has no valid material quantity.")

    with transaction.atomic():
        lock, _ = MaterialLock.objects.get_or_create(
            builder=payment.builder,
            material=payment.material,
            defaults={
                'target_qty': max(Decimal('50.00'), units)
            }
        )

        lock = MaterialLock.objects.select_for_update().get(pk=lock.pk)
        lock.paid_qty += units
        lock.save(update_fields=['paid_qty', 'updated_at'])

        return lock


class MpesaConfigView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        return Response({
            'simulation_mode': bool(getattr(settings, 'MPESA_SIMULATION_MODE', False)),
            'env': getattr(settings, 'MPESA_ENV', 'sandbox'),
            'min_amount': 200,
        })


class MpesaTopUpView(APIView):
    permission_classes = [IsBuilder]

    def post(self, request):
        material_id = request.data.get('material')
        phone_number = request.data.get('phone_number') or request.user.phone_number

        simulate = (
            getattr(settings, 'MPESA_SIMULATION_MODE', False)
            and request.data.get('simulate') is True
        )

        try:
            amount = Decimal(str(request.data.get('amount', '0')))
        except (InvalidOperation, TypeError, ValueError):
            return Response(
                {'error': 'Enter a valid amount.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not amount.is_finite() or amount <= Decimal('0.00'):
            return Response(
                {'error': 'Enter a valid positive amount.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if amount < Decimal('200.00'):
            return Response(
                {'error': 'Minimum M-Pesa top-up is Ksh 200.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not material_id or not phone_number:
            return Response(
                {'error': 'Material and phone number are required.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            material = Material.objects.get(id=material_id, is_active=True)
        except (Material.DoesNotExist, ValueError, TypeError):
            return Response(
                {'error': 'Material not found.'},
                status=status.HTTP_404_NOT_FOUND
            )

        unit_price = Decimal(str(material.unit_price))

        if unit_price <= Decimal('0.00'):
            return Response(
                {'error': 'Material has an invalid unit price.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            units_to_lock = calculate_material_units(amount, unit_price)
        except ValueError:
            return Response(
                {'error': 'Could not calculate material quantity.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if units_to_lock <= Decimal('0.00'):
            return Response(
                {
                    'error': (
                        'This payment is too small to purchase '
                        '0.01 units of this material.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            formatted_phone = format_kenyan_phone(phone_number)
        except ValueError as exc:
            return Response(
                {'error': str(exc)},
                status=status.HTTP_400_BAD_REQUEST
            )

        if simulate:
            with transaction.atomic():
                payment = MpesaPayment.objects.create(
                    builder=request.user,
                    material=material,
                    phone_number=formatted_phone,
                    amount=amount,
                    units_locked=units_to_lock,
                    checkout_request_id=f'SIM-{uuid.uuid4().hex[:10].upper()}',
                    mpesa_receipt_number=f'SK{uuid.uuid4().hex[:8].upper()}',
                    status=MpesaPayment.Status.COMPLETED,
                    result_desc='Simulated M-Pesa confirmation',
                )
                credit_builder_material_lock(payment)

            return Response(
                {
                    'message': (
                        f'Confirmed! Locked {units_to_lock} '
                        f'{material.unit} of {material.name}.'
                    ),
                    'paid_qty': str(units_to_lock),
                    'payment': MpesaPaymentSerializer(payment).data,
                },
                status=status.HTTP_201_CREATED
            )

        if amount != amount.to_integral_value():
            return Response(
                {
                    'error': (
                        'M-Pesa top-up amount must be a '
                        'whole number of Kenya shillings.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            daraja_res = trigger_stk_push(
                phone_number=formatted_phone,
                amount=int(amount),
                account_ref='JengaEscrow',
                description='JengaPoleEsc',
            )
        except Exception:
            return Response(
                {'error': 'Failed to reach M-Pesa Daraja. Please try again.'},
                status=status.HTTP_502_BAD_GATEWAY
            )

        if daraja_res.get('ResponseCode') != '0':
            return Response(
                {
                    'error': (
                        daraja_res.get('errorMessage')
                        or daraja_res.get('ResponseDescription')
                        or 'STK Push failed.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        checkout_id = daraja_res.get('CheckoutRequestID')

        if not checkout_id:
            return Response(
                {'error': 'M-Pesa did not return a checkout request ID.'},
                status=status.HTTP_502_BAD_GATEWAY
            )

        payment = MpesaPayment.objects.create(
            builder=request.user,
            material=material,
            phone_number=formatted_phone,
            amount=amount,
            units_locked=units_to_lock,
            checkout_request_id=checkout_id,
            status=MpesaPayment.Status.PENDING,
            result_desc='Awaiting M-Pesa PIN confirmation',
        )

        return Response(
            {
                'message': (
                    f'STK Push sent to {formatted_phone}! Confirm paying Ksh {int(amount):,} '
                    f'into JengaPole Escrow by entering your M-Pesa PIN.'
                ),
                'payment': MpesaPaymentSerializer(payment).data,
            },
            status=status.HTTP_201_CREATED
        )


class MpesaPaymentStatusView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, pk):
        payment = MpesaPayment.objects.select_related('material').filter(pk=pk).first()
        if not payment:
            return Response(
                {'error': 'Payment record not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        if request.user.role == User.Role.BUILDER and payment.builder_id != request.user.id:
            return Response({'error': 'Forbidden.'}, status=status.HTTP_403_FORBIDDEN)
        if request.user.role == User.Role.STORE_MANAGER and payment.material.store_manager_id != request.user.id:
            return Response({'error': 'Forbidden.'}, status=status.HTTP_403_FORBIDDEN)

        check_param = request.query_params.get('check_daraja', '1')
        check_daraja = check_param not in ('0', 'false', 'False')
        daraja_message = ''

        if (
            check_daraja
            and payment.status == MpesaPayment.Status.PENDING
            and payment.checkout_request_id
            and not payment.checkout_request_id.startswith('SIM-')
        ):
            try:
                daraja_res = query_stk_status(payment.checkout_request_id)
            except Exception:
                return Response({
                    'payment': MpesaPaymentSerializer(payment).data,
                    'daraja_checked': False,
                    'daraja_message': 'Could not reach Safaricom Daraja right now. Retrying...',
                })

            result_code = daraja_res.get('ResultCode')
            result_desc = daraja_res.get('ResultDesc', '')
            error_code = str(daraja_res.get('errorCode', ''))
            error_msg = str(daraja_res.get('errorMessage', ''))

            if result_code is not None:
                try:
                    code_int = int(result_code)
                except (TypeError, ValueError):
                    code_int = None

                if code_int is not None:
                    with transaction.atomic():
                        locked = MpesaPayment.objects.select_for_update().get(pk=payment.pk)
                        if locked.status == MpesaPayment.Status.PENDING:
                            if code_int == 0:
                                locked.status = MpesaPayment.Status.COMPLETED
                                locked.result_desc = result_desc or 'Confirmed via M-Pesa Daraja'
                                locked.mpesa_receipt_number = (
                                    locked.mpesa_receipt_number
                                    or f'DQ{locked.id:06d}'
                                )
                                locked.save(
                                    update_fields=['status', 'result_desc', 'mpesa_receipt_number']
                                )
                                credit_builder_material_lock(locked)
                            else:
                                locked.status = MpesaPayment.Status.FAILED
                                locked.result_desc = result_desc or 'M-Pesa PIN cancelled or payment failed'
                                locked.save(update_fields=['status', 'result_desc'])
                        payment = locked
            elif error_code == '500.001.1001' and 'does not exist' in error_msg.lower():
                age_seconds = (timezone.now() - payment.created_at).total_seconds()
                if age_seconds > 120:
                    with transaction.atomic():
                        locked = MpesaPayment.objects.select_for_update().get(pk=payment.pk)
                        if locked.status == MpesaPayment.Status.PENDING:
                            locked.status = MpesaPayment.Status.FAILED
                            locked.result_desc = 'M-Pesa STK Push expired before PIN was entered.'
                            locked.save(update_fields=['status', 'result_desc'])
                        payment = locked
                else:
                    daraja_message = 'Waiting for you to enter your M-Pesa PIN...'
            else:
                daraja_message = error_msg or 'Waiting for you to enter your M-Pesa PIN...'

        return Response({
            'payment': MpesaPaymentSerializer(payment).data,
            'daraja_checked': check_daraja,
            'daraja_message': daraja_message,
        })


class MpesaCallbackView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request):
        return Response({
            'status': 'ready',
            'message': 'JengaPole M-Pesa Daraja callback endpoint is live. Send Safaricom STK Callback JSON via POST.',
        })

    def post(self, request):
        expected_secret = getattr(settings, 'MPESA_CALLBACK_SECRET', '')
        if expected_secret:
            provided = str(request.query_params.get('token', ''))
            if not hmac.compare_digest(provided, expected_secret):
                return Response(
                    {'ResultCode': 1, 'ResultDesc': 'Unauthorized callback'},
                    status=status.HTTP_403_FORBIDDEN,
                )

        stk_callback = request.data.get('Body', {}).get('stkCallback', {})
        checkout_id = stk_callback.get('CheckoutRequestID')
        result_code = stk_callback.get('ResultCode')
        result_desc = stk_callback.get('ResultDesc', '')

        if not checkout_id:
            return Response(
                {'ResultCode': 0, 'ResultDesc': 'Accepted'},
                status=status.HTTP_200_OK
            )

        try:
            result_code = int(result_code)
        except (TypeError, ValueError):
            return Response(
                {'ResultCode': 1, 'ResultDesc': 'Invalid callback result code'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            with transaction.atomic():
                payment = (
                    MpesaPayment.objects
                    .select_for_update()
                    .get(checkout_request_id=checkout_id)
                )

                if payment.status == MpesaPayment.Status.COMPLETED:
                    return Response(
                        {'ResultCode': 0, 'ResultDesc': 'Already processed'},
                        status=status.HTTP_200_OK
                    )

                if result_code == 0:
                    items = stk_callback.get('CallbackMetadata', {}).get('Item', [])
                    receipt = next(
                        (
                            item.get('Value')
                            for item in items
                            if item.get('Name') == 'MpesaReceiptNumber'
                        ),
                        None
                    )

                    payment.status = MpesaPayment.Status.COMPLETED
                    payment.mpesa_receipt_number = receipt
                    payment.result_desc = result_desc
                    payment.save(
                        update_fields=['status', 'mpesa_receipt_number', 'result_desc']
                    )

                    credit_builder_material_lock(payment)
                else:
                    payment.status = MpesaPayment.Status.FAILED
                    payment.result_desc = result_desc
                    payment.save(update_fields=['status', 'result_desc'])

        except MpesaPayment.DoesNotExist:
            return Response(
                {'ResultCode': 0, 'ResultDesc': 'Accepted'},
                status=status.HTTP_200_OK
            )
        except Exception:
            return Response(
                {'ResultCode': 1, 'ResultDesc': 'Callback processing failed'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

        return Response(
            {'ResultCode': 0, 'ResultDesc': 'Accepted'},
            status=status.HTTP_200_OK
        )


class MpesaPaymentHistoryView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user

        if user.role == User.Role.BUILDER:
            qs = MpesaPayment.objects.filter(
                builder=user
            ).select_related('material', 'builder').order_by('-created_at')
        elif user.role == User.Role.STORE_MANAGER:
            qs = MpesaPayment.objects.filter(
                material__store_manager=user
            ).select_related('material', 'builder').order_by('-created_at')
        else:
            qs = MpesaPayment.objects.none()

        serializer = MpesaPaymentSerializer(qs, many=True)
        return Response(serializer.data)
