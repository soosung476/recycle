import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { createBrowserRouter } from 'react-router';
import { App } from './app/App';
import { makeStore } from './app/store';
import { appRoutes } from './routes/routes';
import './styles/global.css';

/**
 * 개발 서버에서만 MSW 목 API를 켠다(VITE_API_MOCK=false면 끈다).
 * 프로덕션 빌드에서는 import.meta.env.DEV가 false로 바뀌어 동적 import 자체가 빠진다.
 */
async function startMockApi(): Promise<void> {
  if (import.meta.env.DEV && import.meta.env.VITE_API_MOCK !== 'false') {
    const { worker } = await import('./mocks/browser');
    await worker.start({ onUnhandledFrame: 'bypass' });
  }
}

function render(): void {
  const container = document.getElementById('root');
  if (!container) throw new Error('#root 요소가 없습니다.');
  const store = makeStore();
  const router = createBrowserRouter(appRoutes);
  createRoot(container).render(
    <StrictMode>
      <Provider store={store}>
        <App router={router} />
      </Provider>
    </StrictMode>,
  );
}

startMockApi()
  .catch((error: unknown) => {
    console.error('MSW 목 API를 시작하지 못했습니다.', error);
  })
  .finally(render);
