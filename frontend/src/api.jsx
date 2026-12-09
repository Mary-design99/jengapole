import axios from 'axios';

const rawBaseUrl =
  import.meta.env.VITE_API_URL || 'https://jengapole-api.onrender.com';
export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '');

export function resolveMediaUrl(photo) {
  if (!photo) return '';
  if (photo.startsWith('http://') || photo.startsWith('https://')) {
    return photo;
  }
  const path = photo.startsWith('/') ? photo : `/${photo}`;
  const mediaOrigin = (
    import.meta.env.VITE_MEDIA_ORIGIN || API_BASE_URL
  ).replace(/\/+$/, '');
  return `${mediaOrigin}${path}`;
}

export function extractApiError(err, fallback = 'Something went wrong. Please try again.') {
  const data = err?.response?.data;
  if (!data) return err?.message || fallback;
  if (typeof data === 'string') return data;
  if (data.error) return data.error;
  if (data.detail) return data.detail;
  if (typeof data === 'object') {
    const parts = Object.entries(data).map(([field, val]) => {
      const msg = Array.isArray(val)
        ? val.join(', ')
        : typeof val === 'object'
          ? JSON.stringify(val)
          : String(val);
      return field === 'non_field_errors' ? msg : `${field}: ${msg}`;
    });
    if (parts.length > 0) return parts.join(' | ');
  }
  return fallback;
}

const api = axios.create({
  baseURL: API_BASE_URL,
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

let refreshPromise = null;

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    const status = error?.response?.status;
    const url = original?.url || '';

    const isAuthEndpoint =
      url.includes('/auth/login') ||
      url.includes('/auth/register') ||
      url.includes('/auth/refresh');

    if (status === 401 && !original?._retry && !isAuthEndpoint) {
      const refresh = localStorage.getItem('refresh_token');
      if (refresh) {
        original._retry = true;
        try {
          if (!refreshPromise) {
            refreshPromise = axios
              .post(`${API_BASE_URL}/auth/refresh/`, { refresh })
              .finally(() => {
                refreshPromise = null;
              });
          }
          const res = await refreshPromise;
          const newAccess = res.data?.access;
          if (newAccess) {
            localStorage.setItem('access_token', newAccess);
            original.headers.Authorization = `Bearer ${newAccess}`;
            return api(original);
          }
        } catch {
          // Refresh failed; fall through to logout event
        }
      }

      localStorage.removeItem('access_token');
      localStorage.removeItem('refresh_token');
      localStorage.removeItem('jengapole_user');
      window.dispatchEvent(new CustomEvent('jengapole:auth-expired'));
    }

    return Promise.reject(error);
  }
);

export default api;
