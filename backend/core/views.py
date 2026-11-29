
from decimal import Decimal, InvalidOperation, ROUND_DOWN
import uuid

from django.contrib.auth import authenticate
from django.db import transaction
from django.utils import timezone
from django.conf import settings
from django.db.models import Sum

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
    RegisterSerializer,
    MaterialSerializer,
    MaterialLockSerializer,
    MaterialVoucherSerializer,
    MpesaPaymentSerializer,
)

from .mpesa import trigger_stk_push, format_kenyan_phone


# =========================================================
# HELPER: CALCULATE FRACTIONAL MATERIAL QUANTITY
# =========================================================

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


# =========================================================
# 1. USER REGISTRATION
# =========================================================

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


# =========================================================
# 2. ROLE-BASED LOGIN
# =========================================================

class RoleLoginView(APIView):

    permission_classes = [permissions.AllowAny]

    def post(self, request):

        identifier = str(
            request.data.get('email')
            or request.data.get('username')
            or ''
        ).strip()

        password = request.data.get('password') or ''

        user_obj = User.objects.filter(
            email__iexact=identifier
        ).first()

        username = user_obj.username if user_obj else identifier

        user = authenticate(
            username=username,
            password=password
        )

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


# =========================================================
# 3. CURRENT USER PROFILE
# =========================================================

class MeView(APIView):

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):

        return Response(
            UserProfileSerializer(request.user).data
        )


# =========================================================
# 4. PUBLIC MATERIAL CATALOG
# =========================================================

class MaterialViewSet(viewsets.ModelViewSet):

    serializer_class = MaterialSerializer

    parser_classes = [
        MultiPartParser,
        FormParser,
        JSONParser,
    ]

    def get_queryset(self):

        user = self.request.user

        # Store Managers see only their own materials.
        if (
            user.is_authenticated
            and user.role == User.Role.STORE_MANAGER
        ):
            return Material.objects.filter(
                store_manager=user
            ).order_by('-updated_at')

        # Public visitors and Builders see active materials.
        return Material.objects.filter(
            is_active=True
        ).order_by('-created_at')

    def get_permissions(self):

        if self.action in ['list', 'retrieve']:
            return [permissions.AllowAny()]

        return [IsStoreManager()]

    def perform_create(self, serializer):

        serializer.save(
            store_manager=self.request.user,
            is_active=True
        )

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

        return Response(
            serializer.data,
            status=status.HTTP_200_OK
        )


# =========================================================
# 5. BUILDER MATERIAL ESCROW
# =========================================================

class BuilderEscrowViewSet(viewsets.ModelViewSet):

    serializer_class = MaterialLockSerializer

    def get_permissions(self):

        if self.action == 'create':
            return [IsBuilder()]

        return [permissions.IsAuthenticated()]

    def get_queryset(self):

        user = self.request.user

        if user.role == User.Role.BUILDER:

            return MaterialLock.objects.filter(
                builder=user
            ).select_related(
                'material'
            )

        if user.role == User.Role.STORE_MANAGER:

            return MaterialLock.objects.filter(
                material__store_manager=user
            ).select_related(
                'material',
                'builder'
            )

        return MaterialLock.objects.none()

    def perform_create(self, serializer):

        serializer.save(
            builder=self.request.user
        )


# =========================================================
# 6. SIX-DIGIT PICKUP PIN VOUCHERS
# =========================================================

class MaterialVoucherViewSet(viewsets.ModelViewSet):

    serializer_class = MaterialVoucherSerializer

    def get_permissions(self):

        if self.action == 'create':
            return [IsBuilder()]

        return [permissions.IsAuthenticated()]

    def get_queryset(self):

        user = self.request.user

        if user.role == User.Role.BUILDER:

            return MaterialVoucher.objects.filter(
                lock__builder=user
            ).select_related(
                'lock__material',
                'lock__builder'
            ).order_by('-created_at')

        if user.role == User.Role.STORE_MANAGER:

            return MaterialVoucher.objects.filter(
                lock__material__store_manager=user
            ).select_related(
                'lock__material',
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

            lock = MaterialLock.objects.select_for_update().get(
                pk=lock_id
            )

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


# =========================================================
# 7. STORE MANAGER PICKUP PIN REDEMPTION
# =========================================================

class RedeemPickupPinView(APIView):

    permission_classes = [IsStoreManager]

    def post(self, request):

        pin = str(
            request.data.get('pin', '')
        ).strip()

        if len(pin) != 6 or not pin.isdigit():

            return Response(
                {
                    'error': 'Please provide a valid 6-digit Pickup PIN.'
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        try:

            with transaction.atomic():

                # Lock voucher against simultaneous redemption.
                voucher = (
                    MaterialVoucher.objects
                    .select_for_update()
                    .select_related('lock')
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

                # Lock Builder escrow record.
                lock = (
                    MaterialLock.objects
                    .select_for_update()
                    .get(pk=voucher.lock_id)
                )

                # Lock store material record.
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

                # Ensure Builder has paid for the quantity.
                if lock.collected_qty + quantity > lock.paid_qty:

                    return Response(
                        {
                            'error': (
                                'Dispatch exceeds the Builder paid quantity.'
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST
                    )

                # Ensure store has enough physical stock.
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

                # Deduct store stock.
                material.stock_quantity -= quantity

                material.save(
                    update_fields=[
                        'stock_quantity',
                        'updated_at'
                    ]
                )

                # Update Builder collected quantity.
                lock.collected_qty += quantity

                lock.save(
                    update_fields=[
                        'collected_qty',
                        'updated_at'
                    ]
                )

                # Mark voucher as redeemed.
                voucher.status = MaterialVoucher.Status.REDEEMED
                voucher.redeemed_at = timezone.now()

                voucher.save(
                    update_fields=[
                        'status',
                        'redeemed_at'
                    ]
                )

                # This is an estimate, not an actual payout transfer.
                payout_estimate = (
                    quantity * material.unit_price
                )

                return Response(
                    {
                        'message': 'Materials dispatched successfully.',
                        'material': material.name,
                        'dispatched_qty': str(quantity),
                        'remaining_store_stock': str(
                            material.stock_quantity
                        ),
                        'payout_estimate_ksh': str(payout_estimate),
                        'pin_status': voucher.status,
                    },
                    status=status.HTTP_200_OK
                )

        except MaterialVoucher.DoesNotExist:

            return Response(
                {
                    'error': f'No pickup voucher found for PIN {pin}.'
                },
                status=status.HTTP_404_NOT_FOUND
            )


# =========================================================
# 8. CREDIT BUILDER MATERIAL ESCROW
# =========================================================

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

        lock, created = MaterialLock.objects.get_or_create(
            builder=payment.builder,
            material=payment.material,
            defaults={
                'target_qty': max(
                    Decimal('50.00'),
                    units
                )
            }
        )

        lock = MaterialLock.objects.select_for_update().get(
            pk=lock.pk
        )

        lock.paid_qty += units

        lock.save(
            update_fields=[
                'paid_qty',
                'updated_at'
            ]
        )

        return lock


# =========================================================
# 9. M-PESA TOP-UP
# =========================================================

class MpesaTopUpView(APIView):

    permission_classes = [IsBuilder]

    def post(self, request):

        material_id = request.data.get('material')

        phone_number = (
            request.data.get('phone_number')
            or request.user.phone_number
        )

        simulate = (
    getattr(settings, 'MPESA_SIMULATION_MODE', False)
    and request.data.get('simulate') is True
)

        # Validate payment amount.
        try:

            amount = Decimal(
                str(request.data.get('amount', '0'))
            )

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

        # M-Pesa minimum deposit.
        if amount < Decimal('200.00'):

            return Response(
                {'error': 'Minimum M-Pesa top-up is Ksh 200.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not material_id or not phone_number:

            return Response(
                {
                    'error': 'Material and phone number are required.'
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        try:

            material = Material.objects.get(
                id=material_id,
                is_active=True
            )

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

            units_to_lock = calculate_material_units(
                amount,
                unit_price
            )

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

        except Exception:

            return Response(
                {'error': 'Enter a valid Kenyan phone number.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # -------------------------------------------------
        # OFFLINE SIMULATION MODE
        # -------------------------------------------------

        if simulate:

            with transaction.atomic():

                payment = MpesaPayment.objects.create(
                    builder=request.user,
                    material=material,
                    phone_number=formatted_phone,
                    amount=amount,
                    units_locked=units_to_lock,
                    checkout_request_id=(
                        f'SIM-{uuid.uuid4().hex[:10].upper()}'
                    ),
                    mpesa_receipt_number=(
                        f'SK{uuid.uuid4().hex[:8].upper()}'
                    ),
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

        # -------------------------------------------------
        # LIVE SAFARICOM DARAJA STK PUSH
        # -------------------------------------------------

        # Daraja STK Push accepts whole Ksh amounts.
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
                account_ref=f'JP-{material.id}',
                description='JengaPoleLock',
            )

        except Exception:

            return Response(
                {
                    'error': 'Failed to reach M-Pesa Daraja. Please try again.'
                },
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
                {
                    'error': 'M-Pesa did not return a checkout request ID.'
                },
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
            result_desc=daraja_res.get(
                'CustomerMessage',
                'STK Push sent'
            ),
        )

        return Response(
            {
                'message': (
                    'STK Push sent! Enter your M-Pesa PIN on your phone.'
                ),
                'payment': MpesaPaymentSerializer(payment).data,
            },
            status=status.HTTP_201_CREATED
        )


# =========================================================
# 10. M-PESA CALLBACK
# =========================================================

class MpesaCallbackView(APIView):

    permission_classes = [permissions.AllowAny]

    def post(self, request):

        stk_callback = (
            request.data.get('Body', {})
            .get('stkCallback', {})
        )

        checkout_id = stk_callback.get('CheckoutRequestID')
        result_code = stk_callback.get('ResultCode')

        result_desc = stk_callback.get(
            'ResultDesc',
            ''
        )

        if not checkout_id:

            return Response(
                {
                    'ResultCode': 0,
                    'ResultDesc': 'Accepted'
                },
                status=status.HTTP_200_OK
            )

        try:

            result_code = int(result_code)

        except (TypeError, ValueError):

            return Response(
                {
                    'ResultCode': 1,
                    'ResultDesc': 'Invalid callback result code'
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        try:

            with transaction.atomic():

                payment = (
                    MpesaPayment.objects
                    .select_for_update()
                    .get(checkout_request_id=checkout_id)
                )

                # Do not credit an already completed payment again.
                if payment.status == MpesaPayment.Status.COMPLETED:

                    return Response(
                        {
                            'ResultCode': 0,
                            'ResultDesc': 'Already processed'
                        },
                        status=status.HTTP_200_OK
                    )

                if result_code == 0:

                    items = (
                        stk_callback
                        .get('CallbackMetadata', {})
                        .get('Item', [])
                    )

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
                        update_fields=[
                            'status',
                            'mpesa_receipt_number',
                            'result_desc'
                        ]
                    )

                    # Credit Builder escrow only after success.
                    credit_builder_material_lock(payment)

                else:

                    payment.status = MpesaPayment.Status.FAILED
                    payment.result_desc = result_desc

                    payment.save(
                        update_fields=[
                            'status',
                            'result_desc'
                        ]
                    )

        except MpesaPayment.DoesNotExist:

            # Acknowledge callback without exposing payment details.
            return Response(
                {
                    'ResultCode': 0,
                    'ResultDesc': 'Accepted'
                },
                status=status.HTTP_200_OK
            )

        except Exception:

            # A non-zero response allows callback processing to be retried.
            return Response(
                {
                    'ResultCode': 1,
                    'ResultDesc': 'Callback processing failed'
                },
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

        return Response(
            {
                'ResultCode': 0,
                'ResultDesc': 'Accepted'
            },
            status=status.HTTP_200_OK
        )


# =========================================================
# 11. M-PESA DEPOSIT HISTORY
# =========================================================

class MpesaPaymentHistoryView(APIView):

    permission_classes = [
        permissions.IsAuthenticated
    ]

    def get(self, request):

        user = request.user

        if user.role == User.Role.BUILDER:

            qs = MpesaPayment.objects.filter(
                builder=user
            ).select_related(
                'material'
            ).order_by('-created_at')

        elif user.role == User.Role.STORE_MANAGER:

            qs = MpesaPayment.objects.filter(
                material__store_manager=user
            ).select_related(
                'material'
            ).order_by('-created_at')

        else:

            qs = MpesaPayment.objects.none()

        serializer = MpesaPaymentSerializer(
            qs,
            many=True
        )

        return Response(serializer.data)
