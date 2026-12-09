from decimal import Decimal
from django.utils import timezone
from rest_framework import serializers

from .models import (
    User,
    Material,
    MaterialLock,
    MaterialVoucher,
    MpesaPayment,
)
from .mpesa import format_kenyan_phone


class UserProfileSerializer(serializers.ModelSerializer):
    full_name = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            'id',
            'username',
            'email',
            'first_name',
            'last_name',
            'full_name',
            'role',
            'phone_number',
            'hardware_name',
        ]
        read_only_fields = ['id', 'username', 'email', 'role']

    def get_full_name(self, obj):
        return obj.get_full_name() or obj.username


class UserProfileUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ['first_name', 'last_name', 'phone_number', 'hardware_name']

    def validate_phone_number(self, value):
        cleaned = str(value or '').strip()
        if not cleaned:
            return ''
        try:
            return format_kenyan_phone(cleaned)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc))

    def validate(self, attrs):
        user = self.instance
        if user and user.role == User.Role.STORE_MANAGER:
            hardware_name = attrs.get('hardware_name', user.hardware_name)
            if not str(hardware_name or '').strip():
                raise serializers.ValidationError({
                    'hardware_name': 'Hardware store name is required for Store Managers.'
                })
        return attrs


class RegisterSerializer(serializers.ModelSerializer):
    email = serializers.EmailField(required=True)
    password = serializers.CharField(
        write_only=True,
        min_length=6
    )

    class Meta:
        model = User
        fields = [
            'username',
            'email',
            'password',
            'first_name',
            'last_name',
            'role',
            'phone_number',
            'hardware_name',
        ]

    def validate_email(self, value):
        normalized = value.strip().lower()
        if User.objects.filter(email__iexact=normalized).exists():
            raise serializers.ValidationError(
                'An account with this email already exists.'
            )
        return normalized

    def validate_role(self, value):
        if value not in User.Role.values:
            raise serializers.ValidationError("Invalid user role.")
        return value

    def validate_phone_number(self, value):
        cleaned = str(value or '').strip()
        if not cleaned:
            return ''
        try:
            return format_kenyan_phone(cleaned)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc))

    def validate(self, attrs):
        role = attrs.get('role', User.Role.BUILDER)
        hardware_name = str(attrs.get('hardware_name', '') or '').strip()
        if role == User.Role.STORE_MANAGER and not hardware_name:
            raise serializers.ValidationError({
                'hardware_name': 'Hardware store name is required for Store Manager accounts.'
            })
        if role == User.Role.BUILDER:
            attrs['hardware_name'] = ''
        else:
            attrs['hardware_name'] = hardware_name
        return attrs

    def create(self, validated_data):
        password = validated_data.pop('password')

        user = User(**validated_data)
        user.set_password(password)
        user.save()

        return user


class MaterialSerializer(serializers.ModelSerializer):
    """Serializes construction materials including photo URL and stock status."""

    stock_status = serializers.ReadOnlyField()
    store_name = serializers.SerializerMethodField()

    class Meta:
        model = Material
        fields = [
            'id',
            'store_name',
            'name',
            'category',
            'unit',
            'photo',
            'unit_price',
            'stock_quantity',
            'low_stock_threshold',
            'stock_status',
            'is_active',
            'updated_at',
        ]

        read_only_fields = [
            'id',
            'store_name',
            'stock_status',
            'updated_at',
        ]

    def get_store_name(self, obj):
        return obj.store_manager.hardware_name or obj.store_manager.username

    def validate_unit_price(self, value):
        if value <= Decimal('0.00'):
            raise serializers.ValidationError(
                "Unit price must be greater than zero."
            )
        return value

    def validate_stock_quantity(self, value):
        if value < Decimal('0.00'):
            raise serializers.ValidationError(
                "Stock quantity cannot be negative."
            )
        return value

    def validate_low_stock_threshold(self, value):
        if value < Decimal('0.00'):
            raise serializers.ValidationError(
                "Low stock threshold cannot be negative."
            )
        return value

    def validate(self, attrs):
        request = self.context.get('request')

        if request and request.user.is_authenticated:
            if request.user.role != User.Role.STORE_MANAGER:
                raise serializers.ValidationError(
                    "Only Store Managers can manage materials."
                )

        return attrs


class MaterialLockSerializer(serializers.ModelSerializer):
    material_name = serializers.CharField(
        source='material.name',
        read_only=True
    )

    material_category = serializers.CharField(
        source='material.category',
        read_only=True
    )

    material_photo = serializers.ImageField(
        source='material.photo',
        read_only=True
    )

    store_name = serializers.SerializerMethodField()

    unit = serializers.CharField(
        source='material.unit',
        read_only=True
    )

    unit_price = serializers.DecimalField(
        source='material.unit_price',
        max_digits=10,
        decimal_places=2,
        read_only=True
    )

    stock_quantity = serializers.DecimalField(
        source='material.stock_quantity',
        max_digits=10,
        decimal_places=2,
        read_only=True
    )

    stock_status = serializers.CharField(
        source='material.stock_status',
        read_only=True
    )

    builder_name = serializers.SerializerMethodField()

    reserved_qty = serializers.ReadOnlyField()
    uncollected_qty = serializers.ReadOnlyField()
    escrow_value = serializers.ReadOnlyField()

    class Meta:
        model = MaterialLock

        fields = [
            'id',
            'builder_name',
            'material',
            'material_name',
            'material_category',
            'material_photo',
            'store_name',
            'unit',
            'unit_price',
            'stock_quantity',
            'stock_status',
            'target_qty',
            'paid_qty',
            'collected_qty',
            'reserved_qty',
            'uncollected_qty',
            'escrow_value',
        ]

        read_only_fields = [
            'paid_qty',
            'collected_qty',
            'reserved_qty',
            'uncollected_qty',
            'escrow_value',
        ]

    def get_builder_name(self, obj):
        return obj.builder.get_full_name() or obj.builder.username

    def get_store_name(self, obj):
        mgr = obj.material.store_manager
        return mgr.hardware_name or mgr.username

    def validate_target_qty(self, value):
        if value <= Decimal('0.00'):
            raise serializers.ValidationError(
                "Target quantity must be greater than zero."
            )
        return value


class MaterialVoucherSerializer(serializers.ModelSerializer):
    material = serializers.IntegerField(
        source='lock.material.id',
        read_only=True
    )

    material_name = serializers.CharField(
        source='lock.material.name',
        read_only=True
    )

    unit = serializers.CharField(
        source='lock.material.unit',
        read_only=True
    )

    unit_price = serializers.DecimalField(
        source='lock.material.unit_price',
        max_digits=10,
        decimal_places=2,
        read_only=True
    )

    store_name = serializers.SerializerMethodField()
    customer_name = serializers.SerializerMethodField()
    total_value = serializers.SerializerMethodField()

    class Meta:
        model = MaterialVoucher

        fields = [
            'id',
            'pin',
            'lock',
            'material',
            'customer_name',
            'store_name',
            'material_name',
            'unit',
            'unit_price',
            'total_value',
            'quantity',
            'fundi_name',
            'pickup_date',
            'status',
            'created_at',
            'redeemed_at',
        ]

        read_only_fields = [
            'id',
            'pin',
            'status',
            'created_at',
            'redeemed_at',
        ]

    def get_customer_name(self, obj):
        return (
            obj.lock.builder.get_full_name()
            or obj.lock.builder.username
        )

    def get_store_name(self, obj):
        mgr = obj.lock.material.store_manager
        return mgr.hardware_name or mgr.username

    def get_total_value(self, obj):
        return str((obj.quantity * obj.lock.material.unit_price).quantize(Decimal('0.01')))

    def validate_quantity(self, value):
        if value <= Decimal('0.00'):
            raise serializers.ValidationError(
                "Quantity must be greater than zero."
            )
        return value

    def validate_pickup_date(self, value):
        if value < timezone.localdate():
            raise serializers.ValidationError(
                "Pickup date cannot be in the past."
            )
        return value

    def validate(self, attrs):
        request = self.context.get('request')
        lock = attrs.get('lock')

        if request and request.user.is_authenticated:
            if request.user.role != User.Role.BUILDER:
                raise serializers.ValidationError(
                    "Only Builders can create pickup vouchers."
                )

            if lock and lock.builder_id != request.user.id:
                raise serializers.ValidationError(
                    "You cannot create a voucher for another Builder's material lock."
                )

        if lock:
            quantity = attrs.get('quantity')

            if quantity is not None and quantity > lock.uncollected_qty:
                raise serializers.ValidationError({
                    'quantity': (
                        f'Only {lock.uncollected_qty} '
                        f'{lock.material.unit} available to collect.'
                    )
                })

        return attrs


class MpesaPaymentSerializer(serializers.ModelSerializer):
    material_name = serializers.CharField(
        source='material.name',
        read_only=True
    )

    unit = serializers.CharField(
        source='material.unit',
        read_only=True
    )

    builder_name = serializers.SerializerMethodField()

    class Meta:
        model = MpesaPayment

        fields = [
            'id',
            'builder_name',
            'material',
            'material_name',
            'unit',
            'phone_number',
            'amount',
            'units_locked',
            'checkout_request_id',
            'mpesa_receipt_number',
            'status',
            'result_desc',
            'created_at',
        ]

        read_only_fields = [
            'id',
            'builder_name',
            'units_locked',
            'checkout_request_id',
            'mpesa_receipt_number',
            'status',
            'result_desc',
            'created_at',
        ]

    def get_builder_name(self, obj):
        return obj.builder.get_full_name() or obj.builder.username
