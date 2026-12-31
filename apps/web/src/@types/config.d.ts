export {};

declare global {
  interface Config {
    /** Prefix for API paths. Empty: the daemon serves the page and the API from one origin. */
    apiUrl: string;
  }
  interface Window {
    config?: Partial<Config>;
  }
}
