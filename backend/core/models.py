
import random
from decimal import Decimal

from django.conf import settings
from django.contrib.auth.models import AbstractUser
from django.db import models
from django.db.models import Sum


class User(AbstractUser):
    """Custom user enforcing strict separation between Builders and Store Managers."""

    class Role(models.TextChoices):
        BUILDER = 'BUILDER', 'Builder (Homeowner)'
        STORE_MANAGER = 'STORE_MANAGER', 'Hardware Store Manager'

    role = models.CharField(
        max_length=20,
        choices=Role.choices,
        default=Role.BUILDER
    )

    phone_number = models.CharField(
        max_length=15,
        blank=True,
        help_text="Format: 2547XXXXXXXX"
    )

    hardware_name = models.CharField(
        max_length=150,
        blank=True,
        help_text="Populated only for Hardware Store Managers"
    )

    def __str__(self):
        return f"{self.username} ({self.role})"


class Material(models.Model):
    """Construction materials uploaded and managed by the Hardware Store Manager."""

    class Category(models.TextChoices):
        CEMENT = 'Cement', 'Cement'
        WALLING = 'Walling', 'Walling'
        STEEL = 'Steel', 'Steel'
        ROOFING = 'Roofing', 'Roofing'
        AGGREGATES = 'Aggregates', 'Aggregates'
        TIMBER = 'Timber', 'Timber'
        PLUMBING = 'Plumbing', 'Plumbing'
        ELECTRICAL = 'Electrical', 'Electrical'
        PAINT_FINISHING = 'Paint & Finishing', 'Paint & Finishing'
        HARDWARE_FASTENERS = 'Hardware & Fasteners', 'Hardware & Fasteners'
        WATERPROOFING = 'Waterproofing', 'Waterproofing'

    store_manager = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='materials',
        limit_choices_to={'role': User.Role.STORE_MANAGER}
    )

    name = models.CharField(max_length=150)

    category = models.CharField(
        max_length=50,
        choices=Category.choices,
        default=Category.CEMENT
    )

    unit = models.CharField(
        max_length=30,
        default='Bags',
        help_text="e.g., Bags, Stones, Bars, Sheets"
    )

    photo = models.ImageField(
        upload_to='materials/',
        blank=True,
        null=True
    )

    unit_price = models.DecimalField(
        max_digits=10,
        decimal_places=2
    )

    stock_quantity = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00')
    )

    low_stock_threshold = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('25.00')
    )

    is_active = models.BooleanField(default=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @property
    def stock_status(self) -> str:
        if self.stock_quantity == Decimal('0.00'):
            return 'OUT_OF_STOCK'

        if self.stock_quantity < self.low_stock_threshold:
            return 'LOW_STOCK'

        return 'IN_STOCK'

    def __str__(self):
        return (
            f"{self.name} — Ksh {self.unit_price} "
            f"({self.stock_quantity} {self.unit})"
        )


class MaterialLock(models.Model):
    """Virtual Material Escrow Ledger for a specific Builder."""

    builder = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='material_locks',
        limit_choices_to={'role': User.Role.BUILDER}
    )

    material = models.ForeignKey(
        Material,
        on_delete=models.PROTECT,
        related_name='locks'
    )

    target_qty = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('50.00')
    )

    paid_qty = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00')
    )

    collected_qty = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00')
    )

    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ('builder', 'material')

    @property
    def reserved_qty(self):
        """
        Calculate the quantity already assigned
        to active pickup vouchers.
        """

        result = self.vouchers.filter(
            status=MaterialVoucher.Status.ACTIVE
        ).aggregate(
            total=Sum('quantity')
        )

        return result['total'] or Decimal('0.00')

    @property
    def uncollected_qty(self):
        """
        Calculate available paid quantity after subtracting
        collected materials and quantities reserved by active PINs.
        """

        remaining = (
            self.paid_qty
            - self.collected_qty
            - self.reserved_qty
        )

        return max(
            Decimal('0.00'),
            remaining
        )

    @property
    def escrow_value(self):
        return self.uncollected_qty * self.material.unit_price

    def __str__(self):
        return (
            f"{self.builder.username} - {self.material.name}: "
            f"{self.uncollected_qty} remaining"
        )


class MaterialVoucher(models.Model):
    """6-Digit Anti-Theft Pickup PIN generated by a Builder for their Fundi."""

    class Status(models.TextChoices):
        ACTIVE = 'ACTIVE', 'Active'
        REDEEMED = 'REDEEMED', 'Redeemed'
        CANCELLED = 'CANCELLED', 'Cancelled'

    lock = models.ForeignKey(
        MaterialLock,
        on_delete=models.CASCADE,
        related_name='vouchers'
    )

    pin = models.CharField(
        max_length=6,
        unique=True,
        editable=False
    )

    quantity = models.DecimalField(
        max_digits=10,
        decimal_places=2
    )

    fundi_name = models.CharField(max_length=120)

    pickup_date = models.DateField()

    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.ACTIVE
    )

    created_at = models.DateTimeField(auto_now_add=True)

    redeemed_at = models.DateTimeField(
        blank=True,
        null=True
    )

    def save(self, *args, **kwargs):
        if not self.pin:
            while True:
                candidate = str(random.randint(100000, 999999))

                if not MaterialVoucher.objects.filter(
                    pin=candidate
                ).exists():
                    self.pin = candidate
                    break

        super().save(*args, **kwargs)

    def __str__(self):
        return f"Voucher {self.pin} - {self.fundi_name}"


class MpesaPayment(models.Model):
    """Tracks every M-Pesa STK Push top-up and links it to a Builder's MaterialLock."""

    class Status(models.TextChoices):
        PENDING = 'PENDING', 'Pending'
        COMPLETED = 'COMPLETED', 'Completed'
        FAILED = 'FAILED', 'Failed'

    builder = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='mpesa_payments',
        limit_choices_to={'role': User.Role.BUILDER}
    )

    material = models.ForeignKey(
        Material,
        on_delete=models.PROTECT,
        related_name='payments'
    )

    phone_number = models.CharField(max_length=15)

    amount = models.DecimalField(
        max_digits=10,
        decimal_places=2
    )

    units_locked = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal('0.00')
    )

    checkout_request_id = models.CharField(
        max_length=100,
        unique=True,
        blank=True,
        null=True
    )

    mpesa_receipt_number = models.CharField(
        max_length=50,
        blank=True,
        null=True
    )

    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.PENDING
    )

    result_desc = models.CharField(
        max_length=255,
        blank=True
    )

    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return (
            f"{self.builder.username} — "
            f"Ksh {self.amount} ({self.status})"
        )
