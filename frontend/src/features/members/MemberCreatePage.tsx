import { useId, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toApiError } from '../../api/errors';
import { useAppDispatch } from '../../app/hooks';
import { FormAlert } from '../../components/form/FormAlert';
import { clientFormErrors, emptyFormErrors, serverFormErrors } from '../../components/form/formErrors';
import { useFormValues } from '../../components/form/useFormValues';
import { ADMIN_MEMBERS_PATH, memberDetailPath } from '../../routes/paths';
import { SIGNUP_FIELDS, SIGNUP_SECRET_FIELDS } from '../account/accountFields';
import { SignupFormFields } from '../account/AccountFormFields';
import { validateSignup, type SignupField } from '../account/validation';
import { membersApi } from './membersApi';
import { MEMBERS_MESSAGES } from './membersMessages';
import { memberNoticeState } from './membersSlice';

/**
 * 회원 등록(S5, `/admin/members/new`). 접근은 회원 관리 메뉴의 create 실행권(MenuRoute)을 따른다.
 * 가입과 같은 입력·검증을 쓰고 비밀번호 레이블만 '초기 비밀번호'다. 비밀번호가 스토어에 남지 않도록 변이를 추적하지 않는다
 * (track: false). 성공하면 새 회원 상세로 가서 등록 완료 안내를 보이고, 실패하면 비밀번호 입력란을 비운다.
 */
export function MemberCreatePage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { bind, clear, errors, formRef, setErrors, setSubmitting, submitting, values } =
    useFormValues<SignupField>({
      login_id: '',
      display_name: '',
      email: '',
      phone: '',
      password: '',
      password_confirm: '',
    });
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldId = (field: SignupField) => `${idPrefix}-${field}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const validation = validateSignup(values);
    if (!validation.ok) {
      clear(SIGNUP_SECRET_FIELDS);
      setErrors(clientFormErrors(validation.errors));
      return;
    }

    setErrors(emptyFormErrors());
    setSubmitting(true);
    const result = await dispatch(
      membersApi.endpoints.createMember.initiate(validation.value, { track: false }),
    );
    if (result.data) {
      navigate(memberDetailPath(result.data.id), { replace: true, state: memberNoticeState('created') });
      return;
    }
    clear(SIGNUP_SECRET_FIELDS);
    setSubmitting(false);
    setErrors(serverFormErrors(toApiError(result.error), SIGNUP_FIELDS));
  }

  return (
    <section className="page page--account" aria-labelledby={titleId}>
      <p className="back-link-row">
        <Link to={ADMIN_MEMBERS_PATH} className="back-link">
          <span aria-hidden="true">← </span>
          {MEMBERS_MESSAGES.backToList}
        </Link>
      </p>
      <h1 id={titleId}>{MEMBERS_MESSAGES.createTitle}</h1>
      <div className="card">
        <p className="form-notice">{MEMBERS_MESSAGES.createGuide}</p>
        <FormAlert errors={errors} />
        <form
          ref={formRef}
          className="page-form"
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
        >
          <SignupFormFields
            fieldId={fieldId}
            bind={bind}
            errors={errors.fields}
            subject="other"
            passwordLabel="초기 비밀번호"
          />
          <div className="form-actions">
            <button type="submit" className="button" disabled={submitting}>
              등록
            </button>
            <Link className="button button--secondary" to={ADMIN_MEMBERS_PATH}>
              취소
            </Link>
          </div>
        </form>
      </div>
    </section>
  );
}
