import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { createMemoryRouter } from 'react-router';
import { expect } from 'vitest';
import { App } from '../app/App';
import { makeStore, type AppStore } from '../app/store';
import { appRoutes } from '../routes/routes';

type MemoryRouter = ReturnType<typeof createMemoryRouter>;

/** 실제 라우트·스토어·App(복원 포함)을 메모리 라우터로 렌더링한다. */
export function renderApp(path: string, store: AppStore = makeStore()) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const user = userEvent.setup();
  const view = render(
    <Provider store={store}>
      <App router={router} />
    </Provider>,
  );
  return { ...view, store, router, user };
}

export async function waitForPath(router: MemoryRouter, pathname: string): Promise<void> {
  await waitFor(() => {
    expect(router.state.location.pathname).toBe(pathname);
  });
}
