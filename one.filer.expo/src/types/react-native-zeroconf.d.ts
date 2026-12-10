declare module 'react-native-zeroconf' {
    export interface ZeroconfService {
        name: string;
        fullName?: string;
        host?: string;
        port?: number;
        addresses?: string[];
        txt?: Record<string, unknown>;
    }

    export default class Zeroconf {
        on(event: 'resolved', listener: (service: ZeroconfService) => void): void;
        on(event: 'remove', listener: (name: string) => void): void;
        on(event: 'error', listener: (error: unknown) => void): void;
        on(event: string, listener: (...args: unknown[]) => void): void;
        scan(type: string, protocol: string, domain: string): void;
        stop(): void;
        publishService(
            type: string,
            protocol: string,
            domain: string,
            name: string,
            port: number,
            txt?: Record<string, string>
        ): void;
        unpublishService(name: string): void;
        removeDeviceListeners(): void;
    }
}
