export type socketMessageData = {
    type: string;
    content?: any;
};

export type PingData = {
    x: number;
    y: number;
    t: string;
};

export type minimapData = {
    x: number | null;
    y: number | null;
    nick?: string;
    sid?: string;
    updatedAt?: number | null;
};
