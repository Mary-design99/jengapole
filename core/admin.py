from django.contrib import admin

# Register your models here.
from django.contrib.auth.admin import UserAdmin
from .models import User, Material, MaterialLock, MaterialVoucher,MpesaPayment

@admin.register(User)
class CustomUserAdmin(UserAdmin):
    fieldsets = UserAdmin.fieldsets + (
        ('JengaPole Role Info', {'fields': ('role', 'phone_number', 'hardware_name')}),
    )
    list_display = ('username', 'email', 'role', 'hardware_name', 'is_staff')

admin.site.register(Material)
admin.site.register(MaterialLock)
admin.site.register(MaterialVoucher)
admin.site.register(MpesaPayment)
