from decimal import Decimal
from django.contrib.auth import authenticate
from django.db import transaction
from django.utils import timezone
from rest_framework import viewsets, permissions, status
from rest_framework.decorators import action
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken

from .models import User, Material, MaterialLock, MaterialVoucher
from .permissions import IsStoreManager, IsBuilder
from .serializers import (
    UserProfileSerializer,
    RegisterSerializer,
    MaterialSerializer,
    MaterialLockSerializer,
    MaterialVoucherSerializer,
)
import uuid
from .models import User, Material, MaterialLock, MaterialVoucher, MpesaPayment
from .serializers import (
    UserProfileSerializer,
    RegisterSerializer,
    MaterialSerializer,
    MaterialLockSerializer,
    MaterialVoucherSerializer,
    MpesaPaymentSerializer,
)
from .mpesa import trigger_stk_push, format_kenyan_phone


class RegisterView(APIView):
    """Register a new Builder or Store Manager and immediately return JWT tokens."""
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        serializer = RegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        refresh = RefreshToken.for_user(user)
        return Response({
            'access': str(refresh.access_token),
            'refresh': str(refresh),
            'user': UserProfileSerializer(user).data,
        }, status=status.HTTP_201_CREATED)


class RoleLoginView(APIView):
    """
    Role-Based Sign-In:
    Accepts `email` (or `username`) + `password`, returns JWT tokens + user role.
    """
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        identifier = (request.data.get('email') or request.data.get('username') or '').strip()
        password = request.data.get('password') or ''

        user_obj = User.objects.filter(email__iexact=identifier).first()
        username = user_obj.username if user_obj else identifier

        user = authenticate(username=username, password=password)
        if not user:
            return Response(
                {'error': 'Invalid email/username or password.'},
                status=status.HTTP_401_UNAUTHORIZED
            )

        refresh = RefreshToken.for_user(user)
        return Response({
            'access': str(refresh.access_token),
            'refresh': str(refresh),
            'user': UserProfileSerializer(user).data,
        }, status=status.HTTP_200_OK)


class MeView(APIView):
    """Returns the currently authenticated user's profile and role."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        return Response(UserProfileSerializer(request.user).data)


class MaterialViewSet(viewsets.ModelViewSet):
    """
    Hardware Catalog Endpoint:
    - GET /api/materials/        -> Public/Builders browse photos, prices & stock
    - POST /api/materials/       -> Store Manager uploads new material
    - PATCH /api/materials/{id}/ -> Store Manager updates photo, price, or stock
    """
    serializer_class = MaterialSerializer
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get_queryset(self):
        user = self.request.user
        if user.is_authenticated and user.role == User.Role.STORE_MANAGER:
            return Material.objects.filter(store_manager=user).order_by('-updated_at')
        return Material.objects.filter(is_active=True).order_by('name')

    def get_permissions(self):
        if self.action in ['list', 'retrieve']:
            return [permissions.AllowAny()]
        return [IsStoreManager()]

    def perform_create(self, serializer):
        serializer.save(store_manager=self.request.user)

    @action(detail=True, methods=['patch'], permission_classes=[IsStoreManager])
    def update_inventory(self, request, pk=None):
        material = self.get_object()
        serializer = self.get_serializer(material, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data, status=status.HTTP_200_OK)


class BuilderEscrowViewSet(viewsets.ModelViewSet):
    """
    Strictly Private Builder Portal Endpoint:
    - Builders ONLY see their own locked materials.
    - Store Managers see all customer locks for their hardware store.
    """
    serializer_class = MaterialLockSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        if user.role == User.Role.BUILDER:
            return MaterialLock.objects.filter(builder=user).select_related('material')
        if user.role == User.Role.STORE_MANAGER:
            return MaterialLock.objects.filter(
                material__store_manager=user
            ).select_related('material', 'builder')
        return MaterialLock.objects.none()

    def perform_create(self, serializer):
        serializer.save(builder=self.request.user)


class MaterialVoucherViewSet(viewsets.ModelViewSet):
    """
    6-Digit Pickup PIN Vouchers:
    - Builders create PINs for their own locks and only see their own PINs.
    - Store Managers see all scheduled pickups for their hardware store.
    """
    serializer_class = MaterialVoucherSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        if user.role == User.Role.BUILDER:
            return MaterialVoucher.objects.filter(lock__builder=user).select_related('lock__material').order_by('-created_at')
        if user.role == User.Role.STORE_MANAGER:
            return MaterialVoucher.objects.filter(
                lock__material__store_manager=user
            ).select_related('lock__material', 'lock__builder').order_by('-created_at')
        return MaterialVoucher.objects.none()

    def get_permissions(self):
        if self.action == 'create':
            return [IsBuilder()]
        return [permissions.IsAuthenticated()]


class RedeemPickupPinView(APIView):
    """Store Manager 6-Digit PIN Dispatch Endpoint."""
    permission_classes = [IsStoreManager]

    def post(self, request):
        pin = str(request.data.get('pin', '')).strip()
        if len(pin) != 6:
            return Response(
                {'error': 'Please provide a valid 6-digit Pickup PIN.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            with transaction.atomic():
                voucher = (
                    MaterialVoucher.objects
                    .select_for_update()
                    .select_related('lock', 'lock__material')
                    .get(pin=pin, lock__material__store_manager=request.user)
                )

                if voucher.status != MaterialVoucher.Status.ACTIVE:
                    return Response(
                        {'error': f'PIN {pin} has already been {voucher.status.lower()}.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                material = voucher.lock.material
                if material.stock_quantity < voucher.quantity:
                    return Response(
                        {
                            'error': (
                                f'Insufficient stock for {material.name}. '
                                f'Available: {material.stock_quantity} {material.unit}.'
                            )
                        },
                        status=status.HTTP_409_CONFLICT
                    )

                material.stock_quantity -= voucher.quantity
                material.save(update_fields=['stock_quantity', 'updated_at'])

                lock = voucher.lock
                lock.collected_qty = min(lock.paid_qty, lock.collected_qty + voucher.quantity)
                lock.save(update_fields=['collected_qty', 'updated_at'])

                voucher.status = MaterialVoucher.Status.REDEEMED
                voucher.redeemed_at = timezone.now()
                voucher.save(update_fields=['status', 'redeemed_at'])

                payout_amount = Decimal(voucher.quantity) * material.unit_price
                return Response({
                    'message': 'Materials dispatched successfully.',
                    'material': material.name,
                    'dispatched_qty': voucher.quantity,
                    'remaining_store_stock': material.stock_quantity,
                    'payout_settled_ksh': payout_amount,
                }, status=status.HTTP_200_OK)

        except MaterialVoucher.DoesNotExist:
            return Response(
                {'error': f'No active pickup voucher found for PIN {pin}.'},
                status=status.HTTP_404_NOT_FOUND
            )
def credit_builder_material_lock(payment: MpesaPayment):
    """Helper: Atomically credits locked units into the Builder's MaterialLock."""
    lock, _ = MaterialLock.objects.get_or_create(
        builder=payment.builder,
        material=payment.material,
        defaults={'target_qty': max(50, payment.units_locked)},
    )
    lock.paid_qty += payment.units_locked
    lock.save(update_fields=['paid_qty', 'updated_at'])
    return lock


class MpesaTopUpView(APIView):
    """
    POST /api/mpesa/topup/
    Initiates a live M-Pesa Daraja STK Push for a Builder to lock materials polepole.
    Pass {"simulate": true} during offline dev if you want to test without Daraja keys.
    """
    permission_classes = [IsBuilder]

    def post(self, request):
        material_id = request.data.get('material')
        phone_number = request.data.get('phone_number') or request.user.phone_number
        simulate = bool(request.data.get('simulate', False))

        try:
            amount = Decimal(str(request.data.get('amount', 0)))
        except Exception:
            return Response({'error': 'Enter a valid amount.'}, status=status.HTTP_400_BAD_REQUEST)

        if not material_id or not phone_number or amount <= 0:
            return Response(
                {'error': 'material, phone_number, and a positive amount are required.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        material = Material.objects.filter(id=material_id, is_active=True).first()
        if not material:
            return Response({'error': 'Material not found.'}, status=status.HTTP_404_NOT_FOUND)

        units_to_lock = int(amount // material.unit_price)
        if units_to_lock < 1:
            return Response(
                {'error': f'Minimum top-up for {material.name} is Ksh {material.unit_price} (1 unit).'},
                status=status.HTTP_400_BAD_REQUEST
            )

        formatted_phone = format_kenyan_phone(phone_number)

        # Fast offline simulation mode (handy when Daraja sandbox is slow)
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
            return Response({
                'message': f'Confirmed! Locked {units_to_lock} {material.unit} of {material.name}.',
                'payment': MpesaPaymentSerializer(payment).data,
            }, status=status.HTTP_201_CREATED)

        # Live Safaricom Daraja STK Push
        try:
            daraja_res = trigger_stk_push(
                phone_number=formatted_phone,
                amount=int(amount),
                account_ref=f'JP-{material.id}',
                description='JengaPoleLock',
            )
        except Exception as exc:
            return Response(
                {'error': f'Failed to reach M-Pesa Daraja: {str(exc)}'},
                status=status.HTTP_502_BAD_GATEWAY
            )

        if daraja_res.get('ResponseCode') != '0':
            return Response(
                {'error': daraja_res.get('errorMessage') or daraja_res.get('ResponseDescription') or 'STK Push failed.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        payment = MpesaPayment.objects.create(
            builder=request.user,
            material=material,
            phone_number=formatted_phone,
            amount=amount,
            units_locked=units_to_lock,
            checkout_request_id=daraja_res.get('CheckoutRequestID'),
            status=MpesaPayment.Status.PENDING,
            result_desc=daraja_res.get('CustomerMessage', 'STK Push sent'),
        )

        return Response({
            'message': 'STK Push sent! Enter your M-Pesa PIN on your phone.',
            'payment': MpesaPaymentSerializer(payment).data,
        }, status=status.HTTP_201_CREATED)


class MpesaCallbackView(APIView):
    """
    POST /api/mpesa/callback/
    Safaricom Daraja calls this URL after the user enters their M-Pesa PIN.
    """
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        stk_callback = request.data.get('Body', {}).get('stkCallback', {})
        checkout_id = stk_callback.get('CheckoutRequestID')
        result_code = stk_callback.get('ResultCode')
        result_desc = stk_callback.get('ResultDesc', '')

        if not checkout_id:
            return Response({'ResultCode': 0, 'ResultDesc': 'Accepted'})

        try:
            with transaction.atomic():
                payment = MpesaPayment.objects.select_for_update().get(checkout_request_id=checkout_id)
                if payment.status == MpesaPayment.Status.COMPLETED:
                    return Response({'ResultCode': 0, 'ResultDesc': 'Already processed'})

                if result_code == 0:
                    items = stk_callback.get('CallbackMetadata', {}).get('Item', [])
                    receipt = next(
                        (item.get('Value') for item in items if item.get('Name') == 'MpesaReceiptNumber'),
                        None
                    )
                    payment.status = MpesaPayment.Status.COMPLETED
                    payment.mpesa_receipt_number = receipt
                    payment.result_desc = result_desc
                    payment.save(update_fields=['status', 'mpesa_receipt_number', 'result_desc'])
                    credit_builder_material_lock(payment)
                else:
                    payment.status = MpesaPayment.Status.FAILED
                    payment.result_desc = result_desc
                    payment.save(update_fields=['status', 'result_desc'])
        except MpesaPayment.DoesNotExist:
            pass

        return Response({'ResultCode': 0, 'ResultDesc': 'Accepted'})


class MpesaPaymentHistoryView(APIView):
    """GET /api/mpesa/history/ — Builder sees only their own M-Pesa deposits."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        if user.role == User.Role.BUILDER:
            qs = MpesaPayment.objects.filter(builder=user).select_related('material').order_by('-created_at')
        elif user.role == User.Role.STORE_MANAGER:
            qs = MpesaPayment.objects.filter(material__store_manager=user).select_related('material').order_by('-created_at')
        else:
            qs = MpesaPayment.objects.none()

        return Response(MpesaPaymentSerializer(qs, many=True).data)

