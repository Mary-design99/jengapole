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
