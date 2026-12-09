from django.urls import path, include
from rest_framework.routers import DefaultRouter
from rest_framework_simplejwt.views import TokenRefreshView
from .views import (
    ApiRootView,
    RegisterView,
    RoleLoginView,
    MeView,
    MaterialViewSet,
    BuilderEscrowViewSet,
    MaterialVoucherViewSet,
    RedeemPickupPinView,
    MpesaConfigView,
    MpesaTopUpView,
    MpesaPaymentStatusView,
    MpesaCallbackView,
    MpesaPaymentHistoryView,
)

router = DefaultRouter()
router.register(r'materials', MaterialViewSet, basename='material')
router.register(r'escrow-locks', BuilderEscrowViewSet, basename='escrow-lock')
router.register(r'vouchers', MaterialVoucherViewSet, basename='voucher')

urlpatterns = [
    path('', ApiRootView.as_view(), name='service-root'),
    path('api/auth/register/', RegisterView.as_view(), name='auth-register'),
    path('api/auth/login/', RoleLoginView.as_view(), name='auth-login'),
    path('api/auth/refresh/', TokenRefreshView.as_view(), name='auth-refresh'),
    path('api/auth/me/', MeView.as_view(), name='auth-me'),
    path('api/', include(router.urls)),
    path('api/dispatch-pin/', RedeemPickupPinView.as_view(), name='dispatch-pin'),
    path('api/mpesa/config/', MpesaConfigView.as_view(), name='mpesa-config'),
    path('api/mpesa/topup/', MpesaTopUpView.as_view(), name='mpesa-topup'),
    path('api/mpesa/payments/<int:pk>/status/', MpesaPaymentStatusView.as_view(), name='mpesa-status'),
    path('api/mpesa/callback/', MpesaCallbackView.as_view(), name='mpesa-callback'),
    path('api/mpesa/history/', MpesaPaymentHistoryView.as_view(), name='mpesa-history'),
]
