from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    RegisterView,
    RoleLoginView,
    MeView,
    MaterialViewSet,
    BuilderEscrowViewSet,
    MaterialVoucherViewSet,
    RedeemPickupPinView,
    MpesaTopUpView,
    MpesaCallbackView,
    MpesaPaymentHistoryView,
)

router = DefaultRouter()
router.register(r'materials', MaterialViewSet, basename='material')
router.register(r'escrow-locks', BuilderEscrowViewSet, basename='escrow-lock')
router.register(r'vouchers', MaterialVoucherViewSet, basename='voucher')

urlpatterns = [
    path('api/auth/register/', RegisterView.as_view(), name='auth-register'),
    path('api/auth/login/', RoleLoginView.as_view(), name='auth-login'),
    path('api/auth/me/', MeView.as_view(), name='auth-me'),
    path('api/', include(router.urls)),
    path('api/dispatch-pin/', RedeemPickupPinView.as_view(), name='dispatch-pin'),
    path('api/mpesa/topup/', MpesaTopUpView.as_view(), name='mpesa-topup'),
    path('api/mpesa/callback/', MpesaCallbackView.as_view(), name='mpesa-callback'),
    path('api/mpesa/history/', MpesaPaymentHistoryView.as_view(), name='mpesa-history'),
]
