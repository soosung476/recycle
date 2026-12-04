"""Alembic이 보는 모델 모음.

기능 폴더에 모델을 추가하면 여기서 import해 `Base.metadata`에 올린다.
"""

from app.auth.models import LoginHistory, RefreshToken, RefreshTokenFamily
from app.core.orm import Base
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.members.models import Member, MemberHistory, Role
from app.permissions.models import (
    Delegation,
    Menu,
    PermissionHistory,
    RoleMenuAccess,
    RoleMenuAction,
)
from app.raw_data.models import (
    RawBin,
    RawBinCollection,
    RawBinMeasurement,
    RawLoadFile,
    RawLoadIssue,
)
from app.results.models import (
    ResultActivePeriod,
    ResultBatch,
    ResultBatchHistory,
    ResultBinHourly,
    ResultBinLatest,
    ResultUpload,
    ResultUploadError,
)
from app.zones.models import MemberZone

__all__ = [
    "Base",
    "Delegation",
    "InspectionRequest",
    "InspectionRequestHistory",
    "LoginHistory",
    "Member",
    "MemberHistory",
    "MemberZone",
    "Menu",
    "PermissionHistory",
    "RawBin",
    "RawBinCollection",
    "RawBinMeasurement",
    "RawLoadFile",
    "RawLoadIssue",
    "RefreshToken",
    "RefreshTokenFamily",
    "ResultActivePeriod",
    "ResultBatch",
    "ResultBatchHistory",
    "ResultBinHourly",
    "ResultBinLatest",
    "ResultUpload",
    "ResultUploadError",
    "Role",
    "RoleMenuAccess",
    "RoleMenuAction",
]
