interface Config {
  // One key per backend/service URL or public client id. Adding a key means
  // updating every config/config.<env>.js in the same change.
  apiUrl: string;
}

export declare global {
  interface Window {
    config: Config;
  }
}
