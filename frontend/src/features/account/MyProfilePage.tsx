import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, useGetMyProfileQuery } from '../../api/api';
import { toApiError } from '../../api/errors';
import type { MyProfile } from '../../api/types';
import { useAppDispatch } from '../../app/hooks';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormAlert } from '../../components/form/FormAlert';
import { FormField } from '../../components/form/FormField';
import {
  clientFormErrors,
  emptyFormErrors,
  serverFormErrors,
} from '../../components/form/formErrors';
import { useFormValues } from '../../components/form/useFormValues';
import { Spinner } from '../../components/Spinner';
import { StatusBadge } from '../../components/StatusBadge';
import { passwordPathFor, type Area } from '../../routes/paths';
import { currentUserUpdated } from '../auth/authSlice';
import {
  ACCOUNT_STATUS_LABELS,
  ACCOUNT_STATUS_TONES,
  labelOf,
  REGISTERED_VIA_LABELS,
  ROLE_LABELS,
  toneOf,
} from './accountLabels';
import { validateProfileUpdate, type ProfileField, type ProfileInput } from './validation';

export const PROFILE_SAVED_MESSAGE = '저장했습니다.';

const PROFILE_FIELDS: readonly ProfileField[] = ['display_name', 'email', 'phone'];

const PROFILE_HINTS = {
  display_name: '화면에 표시할 이름입니다. 50자 이하입니다.',
  email: '예: name@example.com. 영문 소문자로 저장하며, 다른 계정이 쓰는 이메일은 쓸 수 없습니다.',
  phone: '숫자 10~11자리입니다. 하이픈(-)을 넣어도 되고, 비우고 저장하면 삭제합니다.',
} as const;

function toFormValues(profile: MyProfile): ProfileInput {
  return {
    display_name: profile.display_name,
    email: profile.email,
    phone: profile.phone ?? '',
  };
}

/** 계정 정보(조회 전용): 아이디·역할·계정 상태·가입일·등록 경로 */
function ProfileSummary({ profile }: { profile: MyProfile }) {
  const titleId = useId();
  const statusLabel = labelOf(ACCOUNT_STATUS_LABELS, profile.status);
  return (
    <section className="card" aria-labelledby={titleId}>
      <h2 id={titleId}>계정 정보(조회 전용)</h2>
      <dl className="definition-grid">
        <dt>아이디</dt>
        <dd>{profile.login_id}</dd>
        <dt>역할</dt>
        <dd>{labelOf(ROLE_LABELS, profile.role)}</dd>
        <dt>계정 상태</dt>
        <dd>
          <StatusBadge tone={toneOf(ACCOUNT_STATUS_TONES, profile.status)} label={statusLabel} />
        </dd>
        <dt>가입일</dt>
        <dd>{profile.created_at}</dd>
        <dt>등록 경로</dt>
        <dd>{labelOf(REGISTERED_VIA_LABELS, profile.registered_via)}</dd>
      </dl>
    </section>
  );
}

/**
 * 정보 수정: 표시 이름·이메일·휴대전화. 저장하면 서버 응답(최신 정보)으로 입력값·조회 캐시·헤더 이름을 바꾸고,
 * 취소하면 API를 부르지 않고 마지막으로 불러온 값(profile)으로 되돌린다.
 */
function ProfileEditForm({ profile, area }: { profile: MyProfile; area: Area }) {
  const dispatch = useAppDispatch();
  const {
    bind,
    errors,
    formRef,
    setErrors,
    setSubmitting,
    setValues,
    submitting,
    values,
  } = useFormValues<ProfileField>(toFormValues(profile));
  const [saved, setSaved] = useState(false);
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldId = (field: ProfileField) => `${idPrefix}-${field}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSaved(false);
    const validation = validateProfileUpdate(values);
    if (!validation.ok) {
      setErrors(clientFormErrors(validation.errors));
      return;
    }

    setErrors(emptyFormErrors());
    setSubmitting(true);
    const result = await dispatch(
      api.endpoints.updateMyProfile.initiate(validation.value, { track: false }),
    );
    setSubmitting(false);
    if (result.data) {
      const updated = result.data;
      dispatch(api.util.updateQueryData('getMyProfile', undefined, () => updated));
      dispatch(currentUserUpdated({ display_name: updated.display_name }));
      setValues(toFormValues(updated));
      setSaved(true);
      return;
    }
    setErrors(serverFormErrors(toApiError(result.error), PROFILE_FIELDS));
  }

  function handleCancel() {
    setValues(toFormValues(profile));
    setErrors(emptyFormErrors());
    setSaved(false);
  }

  const { fields } = errors;

  return (
    <section className="card" aria-labelledby={titleId}>
      <h2 id={titleId}>정보 수정</h2>
      {saved && (
        <p role="status" className="form-success">
          {PROFILE_SAVED_MESSAGE}
        </p>
      )}
      <FormAlert errors={errors} />
      <form
        ref={formRef}
        className="page-form"
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
      >
        <FormField
          id={fieldId('display_name')}
          label="표시 이름"
          requirement="required"
          hint={PROFILE_HINTS.display_name}
          error={fields.display_name}
          autoComplete="nickname"
          {...bind('display_name')}
        />
        <FormField
          id={fieldId('email')}
          label="이메일"
          requirement="required"
          hint={PROFILE_HINTS.email}
          error={fields.email}
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          {...bind('email')}
        />
        <FormField
          id={fieldId('phone')}
          label="휴대전화"
          requirement="optional"
          hint={PROFILE_HINTS.phone}
          error={fields.phone}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          {...bind('phone')}
        />
        <div className="form-actions">
          <button type="submit" className="button" disabled={submitting}>
            저장
          </button>
          <button
            type="button"
            className="button button--secondary"
            onClick={handleCancel}
            disabled={submitting}
          >
            취소
          </button>
        </div>
      </form>
      <p className="card__footer">
        비밀번호는 별도 화면에서 바꿉니다. <Link to={passwordPathFor(area)}>비밀번호 변경하기</Link>
      </p>
    </section>
  );
}

/**
 * 내 정보(R-6). 사용자 영역 `/me`와 관리자 영역 `/admin/me`가 같은 컴포넌트를 쓴다.
 * 화면에 들어올 때마다 GET /api/v1/me로 다시 불러온다.
 */
export function MyProfilePage({ area }: { area: Area }) {
  const titleId = useId();
  const { data, isError, isFetching, refetch, fulfilledTimeStamp } = useGetMyProfileQuery(
    undefined,
    { refetchOnMountOrArgChange: true },
  );

  let content;
  if (isError) {
    content = <ErrorNotice onRetry={() => void refetch()} retrying={isFetching} />;
  } else if (!data) {
    content = <Spinner label="내 정보를 불러오는 중입니다" />;
  } else {
    content = (
      <>
        <ProfileSummary profile={data} />
        {/* 다시 불러올 때마다(조회 완료 시각이 바뀌면) 입력값을 새 값으로 시작한다. */}
        <ProfileEditForm key={fulfilledTimeStamp} profile={data} area={area} />
      </>
    );
  }

  return (
    <section className="page page--account" aria-labelledby={titleId}>
      <h1 id={titleId}>내 정보</h1>
      {content}
    </section>
  );
}
