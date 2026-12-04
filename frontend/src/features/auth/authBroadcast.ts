/**
 * 같은 출처의 다른 탭에 로그아웃을 알린다(A10).
 * BroadcastChannel이 없는 환경에서는 조용히 건너뛴다.
 */
export const AUTH_CHANNEL_NAME = 'recycle-priority:auth';

export interface LogoutBroadcastMessage {
  type: 'logout';
}

const LOGOUT_MESSAGE: LogoutBroadcastMessage = { type: 'logout' };

/** 이 탭에서 구독 중인 채널. 같은 객체로 보내면 이 탭은 자기 메시지를 받지 않는다. */
let activeChannel: BroadcastChannel | null = null;

function openChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(AUTH_CHANNEL_NAME);
  } catch {
    return null;
  }
}

export function isLogoutMessage(data: unknown): data is LogoutBroadcastMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Record<string, unknown>).type === LOGOUT_MESSAGE.type
  );
}

/** 다른 탭의 로그아웃 알림을 구독한다. 반환값을 호출하면 구독을 끝내고 채널을 닫는다. */
export function subscribeLogoutBroadcast(onLogout: () => void): () => void {
  const channel = openChannel();
  if (!channel) return () => {};
  const handleMessage = (event: MessageEvent) => {
    if (isLogoutMessage(event.data)) onLogout();
  };
  channel.addEventListener('message', handleMessage);
  activeChannel = channel;
  return () => {
    channel.removeEventListener('message', handleMessage);
    channel.close();
    if (activeChannel === channel) activeChannel = null;
  };
}

/** 다른 탭에 로그아웃을 알린다. */
export function broadcastLogout(): void {
  if (activeChannel) {
    activeChannel.postMessage(LOGOUT_MESSAGE);
    return;
  }
  const channel = openChannel();
  if (!channel) return;
  channel.postMessage(LOGOUT_MESSAGE);
  channel.close();
}
