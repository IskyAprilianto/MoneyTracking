export async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: options.body instanceof Blob
      ? options.headers
      : { 'Content-Type': 'application/json', ...options.headers }
  });
  const contentType = response.headers.get('content-type') || '';
  const result = contentType.includes('application/json') ? await response.json() : null;
  if (response.status === 401) {
    window.location.assign('/login');
    throw new Error(result?.error || 'Sesi berakhir. Silakan masuk kembali.');
  }
  if (!response.ok) throw new Error(result?.error || 'Permintaan tidak berhasil.');
  return result;
}

export const get = url => request(url);
export const post = (url, body) => request(url, { method: 'POST', body: JSON.stringify(body) });
export const put = (url, body) => request(url, { method: 'PUT', body: JSON.stringify(body) });
export const remove = url => request(url, { method: 'DELETE' });