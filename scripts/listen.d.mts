export declare const DEFAULT_PORT: number;
export declare function listenAddress(env: Record<string, string | undefined>): {
  host: string;
  network: boolean;
  note?: string;
};
export declare function listenPort(env: Record<string, string | undefined>): number;
