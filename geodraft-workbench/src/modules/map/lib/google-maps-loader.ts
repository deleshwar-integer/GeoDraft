/// <reference types="google.maps" />

const CALLBACK = '__geodraftGoogleMapsReady';
const TIMEOUT_MS = 20_000;

declare global {
  interface Window {
    __geodraftGoogleMapsReady?: () => void;
    /** Google calls this when it refuses the key: the API is not enabled for it, or this page's address is not allowed. */
    gm_authFailure?: () => void;
  }
}

let loading: Promise<void> | null = null;

/**
 * Load Google's Maps JavaScript API once, with the libraries Street View uses. A failed load can be tried again.
 * This is Google's documented loader: a script tag with a callback, then `importLibrary` for each library.
 */
export function loadGoogleMaps(key: string) {
  if (!loading) {
    const attempt = new Promise<void>((resolve, reject) => {
      if (window.google?.maps) {
        resolve();
        return;
      }
      const script = document.createElement('script');
      const fail = (message: string) => {
        window.clearTimeout(timer);
        script.remove();
        reject(new Error(message));
      };
      const timer = window.setTimeout(() => fail('Google Maps did not load in time.'), TIMEOUT_MS);
      window[CALLBACK] = () => {
        window.clearTimeout(timer);
        resolve();
      };
      script.src = 'https://maps.googleapis.com/maps/api/js?'
        + new URLSearchParams({ key, v: 'weekly', loading: 'async', callback: CALLBACK });
      script.async = true;
      script.onerror = () => fail('The Google Maps script could not be loaded.');
      document.head.append(script);
    }).then(async () => {
      await Promise.all(['maps', 'streetView', 'geometry'].map(library => google.maps.importLibrary(library)));
    });
    loading = attempt;
    attempt.catch(() => {
      if (loading === attempt) loading = null;
    });
  }
  return loading;
}
