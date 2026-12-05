export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type Opts = { method?: string; body?: unknown };

async function request(path: string, { method = 'GET', body }: Opts = {}): Promise<Response> {
  const headers: Record<string, string> = { 'x-kagaz': '1' };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`/api${path}`, { method, headers, body: payload, credentials: 'same-origin' });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      message = (await res.json()).error ?? message;
    } catch {}
    if (res.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('kagaz:signed-out'));
    throw new ApiError(res.status, message);
  }
  return res;
}

export const api = async <T = any>(path: string, opts?: Opts): Promise<T> => (await request(path, opts)).json();
export const apiBlob = async (path: string, opts?: Opts): Promise<Blob> => (await request(path, opts)).blob();
export const fileUrl = (id: string, download = false) => `/api/files/${id}${download ? '?download=1' : ''}`;
