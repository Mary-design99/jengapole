from rest_framework import permissions
from .models import User


class IsStoreManager(permissions.BasePermission):
    """Allows write access strictly to authenticated Hardware Store Managers."""

    def has_permission(self, request, view):
        return bool(
            request.user
            and request.user.is_authenticated
            and request.user.role == User.Role.STORE_MANAGER
        )


class IsBuilder(permissions.BasePermission):
    """Allows access strictly to authenticated Builders."""

    def has_permission(self, request, view):
        return bool(
            request.user
            and request.user.is_authenticated
            and request.user.role == User.Role.BUILDER
        )
