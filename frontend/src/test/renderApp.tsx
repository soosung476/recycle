import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { createMemoryRouter } from 'react-router';
import { expect } from 'vitest';
import { App } from '../app/App';
import { makeStore, type AppStore } from '../app/store';
import { appRoutes } from '../routes/routes';

type MemoryRouter = ReturnType<typeof createMemoryRouter>;
type InitialEntry = string | { pathname: string; state?: unknown };

/** 실제 라우트·스토어·App(복원 포함)을 메모리 라우터로 렌더링한다. 라우터 state도 넘길 수 있다. */
export function renderApp(entry: InitialEntry, store: AppStore = makeStore()) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [entry] });
  const user = userEvent.setup();
  const view = render(
    <Provider store={store}>
      <App router={router} />
    </Provider>,
  );
  return { ...view, store, router, user };
}

export type RenderedApp = ReturnType<typeof renderApp>;

export async function waitForPath(router: MemoryRouter, pathname: string): Promise<void> {
  await waitFor(() => {
    expect(router.state.location.pathname).toBe(pathname);
  });
}

/** 로그인 화면에서 아이디·비밀번호를 넣고 제출한다. */
export async function submitLogin(
  user: RenderedApp['user'],
  loginId: string,
  password: string,
  buttonName: '로그인' | '관리자 로그인' = '로그인',
): Promise<void> {
  if (loginId) await user.type(await screen.findByLabelText('아이디'), loginId);
  if (password) await user.type(screen.getByLabelText('비밀번호'), password);
  await user.click(screen.getByRole('button', { name: buttonName }));
}

/** 입력란의 오류 문구 요소(aria-describedby가 가리키는 요소 중 오류)를 찾는다. */
export function fieldErrorOf(input: HTMLElement): HTMLElement | null {
  const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  for (const id of ids) {
    const element = document.getElementById(id);
    if (element?.classList.contains('form-field__error')) return element;
  }
  return null;
}
