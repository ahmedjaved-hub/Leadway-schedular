import type { Server } from 'node:http';

export function createMediaProxyServer(options: { secret: string }): Server;
