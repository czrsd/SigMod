class PacketReader {
    constructor(buffer) {
        if (buffer instanceof DataView) this.view = buffer;
        else if (ArrayBuffer.isView(buffer)) {
            this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        } else this.view = new DataView(buffer);
        this.offset = 0;
    }
    ensure(size) {
        if (!Number.isSafeInteger(size) || size < 0 || this.offset + size > this.view.byteLength) {
            throw new RangeError('Packet is truncated');
        }
    }
    uint8() {
        this.ensure(1);
        return this.view.getUint8(this.offset++);
    }
    uint16LE() {
        this.ensure(2);
        const value = this.view.getUint16(this.offset, true);
        this.offset += 2;
        return value;
    }
    uint32LE() {
        this.ensure(4);
        const value = this.view.getUint32(this.offset, true);
        this.offset += 4;
        return value;
    }
    int16LE() {
        this.ensure(2);
        const value = this.view.getInt16(this.offset, true);
        this.offset += 2;
        return value;
    }
    int32LE() {
        this.ensure(4);
        const value = this.view.getInt32(this.offset, true);
        this.offset += 4;
        return value;
    }
    float64LE() {
        this.ensure(8);
        const value = this.view.getFloat64(this.offset, true);
        this.offset += 8;
        return value;
    }
    utf8z(maxBytes = this.remaining, allowUnterminated = false) {
        const start = this.offset;
        const end = Math.min(this.view.byteLength, start + maxBytes);
        while (this.offset < end && this.view.getUint8(this.offset) !== 0) this.offset += 1;
        if (this.offset >= end) {
            if (!allowUnterminated) throw new RangeError('Missing string terminator');
            const value = decoder.decode(new Uint8Array(this.view.buffer, this.view.byteOffset + start, end - start));
            this.offset = end;
            return value;
        }
        const value = decoder.decode(new Uint8Array(this.view.buffer, this.view.byteOffset + start, this.offset - start));
        this.offset += 1;
        return value;
    }
    skip(size) {
        this.ensure(size);
        this.offset += size;
    }
    get remaining() {
        return this.view.byteLength - this.offset;
    }
}
class PacketWriter {
    constructor(size) {
        this.view = new DataView(new ArrayBuffer(size));
        this.offset = 0;
    }
    ensure(size) {
        if (!Number.isSafeInteger(size) || size < 0 || this.offset + size > this.view.byteLength) {
            throw new RangeError('Packet writer overflow');
        }
    }
    uint8(value) {
        this.ensure(1);
        this.view.setUint8(this.offset++, value);
        return this;
    }
    int32LE(value) {
        this.ensure(4);
        this.view.setInt32(this.offset, value, true);
        this.offset += 4;
        return this;
    }
    uint32LE(value) {
        this.ensure(4);
        this.view.setUint32(this.offset, value, true);
        this.offset += 4;
        return this;
    }
    bytes(value) {
        const bytes = ArrayBuffer.isView(value)
            ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
            : value instanceof ArrayBuffer
              ? new Uint8Array(value)
              : Uint8Array.from(value);
        this.ensure(bytes.byteLength);
        new Uint8Array(this.view.buffer, this.offset, bytes.byteLength).set(bytes);
        this.offset += bytes.byteLength;
        return this;
    }
    utf8z(value) {
        const bytes = encoder.encode(String(value));
        return this.bytes(bytes).uint8(0);
    }
    buffer() {
        return this.view.buffer.slice(0, this.offset);
    }
}
class OpcodeMap {
    constructor() {
        this.outgoing = new Uint8Array(256);
        this.incoming = new Uint8Array(256);
        this.ready = false;
    }
    accept(permutation) {
        if (permutation.length !== 256) throw new RangeError('Invalid opcode map');
        const values = Array.from(permutation);
        if (values.some((value) => !Number.isInteger(value) || value < 0 || value > 255) || new Set(values).size !== 256) {
            throw new RangeError('Opcode map is not a permutation');
        }
        this.outgoing.set(permutation);
        for (let index = 0; index < permutation.length; index += 1) {
            this.incoming[permutation[index]] = index;
        }
        this.ready = true;
    }
    encode(opcode) {
        if (!this.ready) throw new Error('Opcode map is not ready');
        if (!Number.isInteger(opcode) || opcode < 0 || opcode > 255) throw new RangeError('Invalid opcode');
        return this.outgoing[opcode];
    }
    decode(opcode) {
        if (!this.ready) throw new Error('Opcode map is not ready');
        if (!Number.isInteger(opcode) || opcode < 0 || opcode > 255) throw new RangeError('Invalid opcode');
        return this.incoming[opcode];
    }
}
class HostAdapter extends Emitter {
    constructor(kind, resources, logger) {
        super();
        this.kind = kind;
        this.resources = resources;
        this.logger = logger;
    }
    isReady() {
        return false;
    }
    snapshot() {
        return {
            connected: false,
            playing: false,
            selectedView: null,
            position: null,
            score: 0,
            ownedCount: 0,
            border: null,
            latency: null,
            playerCount: null,
        };
    }
    ownedIds() {
        return new Set();
    }
    selectedOwnedIds() {
        return this.ownedIds();
    }
    selectedScore() {
        return this.snapshot().score;
    }
    isRespawnable() {
        return false;
    }
    respawnCooldownRemaining() {
        return 0;
    }
    topLeader() {
        return null;
    }
    viewportCells() {
        return [];
    }
    localClan() {
        return '';
    }
    sendPlay() {
        return false;
    }
    sendChat() {
        return false;
    }
    sendMove() {
        return false;
    }
    sendAction() {
        return false;
    }
    setMovementOverride() {}
    start() {}
    destroy() {
        this.resources.dispose();
        this.clear();
    }
}
class LeaderboardTracker {
    constructor(emit) {
        this.emit = emit;
        this.top10StartedAt = null;
        this.firstStartedAt = null;
        this.topLeader = null;
    }
    finishTimer(property, key, now) {
        const startedAt = this[property];
        if (startedAt === null) return;
        this[property] = null;
        this.emit('leaderboard-time', {
            top10: 0,
            first: 0,
            [key]: Math.floor((now - startedAt) / 1_000),
        });
    }
    finish(now = Date.now()) {
        this.finishTimer('top10StartedAt', 'top10', now);
        this.finishTimer('firstStartedAt', 'first', now);
    }
    recordPosition(position) {
        const now = Date.now();
        const inTop10 = position !== null && position <= 10;
        if (inTop10) {
            if (this.top10StartedAt === null) this.top10StartedAt = now;
        } else {
            this.finishTimer('top10StartedAt', 'top10', now);
        }
        if (position === 1) {
            if (this.firstStartedAt === null) this.firstStartedAt = now;
        } else {
            this.finishTimer('firstStartedAt', 'first', now);
        }
        this.emit('leaderboard-position', { position, inTop10 });
    }
    decodePosition(reader) {
        const count = reader.uint32LE();
        let position = null;
        let topLeader = null;
        for (let index = 0; index < count && index < 1_000; index += 1) {
            const isPlayer = Boolean(reader.uint32LE());
            const name = reader.utf8z().replace(/^\{[^}]*\}/, '');
            const entryPosition = reader.uint32LE();
            reader.uint32LE();
            if (index === 0) topLeader = { name, isSelf: isPlayer };
            if (isPlayer) position = entryPosition;
        }
        this.topLeader = topLeader;
        this.recordPosition(position);
    }
    decodeText(reader) {
        const entries = [];
        const count = reader.uint32LE();
        for (let index = 0; index < count && index < 1_000; index += 1) {
            entries.push(reader.utf8z());
        }
        this.emit('leaderboard-text', entries);
    }
}
const PROTOCOL_EVENTS = [
    'open',
    'close',
    'error',
    'packet',
    'owned-cell',
    'play-state',
    'cells-cleared',
    'play-sent',
    'border',
    'chat',
    'leaderboard',
    'leaderboard-position',
    'leaderboard-time',
    'leaderboard-text',
    'kill',
    'world-update',
    'password-required',
    'stats',
];
const applyMovementOverride = (override, x, y) => {
    if (!override) return { x, y };
    if (override.lock === 'horizontal') return { x, y: override.y };
    if (override.lock === 'vertical') return { x: override.x, y };
    return { x: override.x, y: override.y };
};
const readWorldBorder = (reader) => {
    const left = reader.float64LE();
    const top = reader.float64LE();
    const right = reader.float64LE();
    const bottom = reader.float64LE();
    return { left, top, right, bottom, width: right - left, height: bottom - top };
};
const readChatMessage = (reader) => {
    reader.skip(1);
    const red = reader.uint8();
    const green = reader.uint8();
    const blue = reader.uint8();
    const name = reader.utf8z();
    const message = reader.utf8z();
    return { name: name.trim() || 'Unnamed', message, color: `#${rgbToHex(red, green, blue)}` };
};
const readStatsPacket = (reader) => {
    try {
        return JSON.parse(reader.utf8z(10_000, true));
    } catch {
        return null;
    }
};
const remainingBuffer = (reader) => {
    const start = reader.view.byteOffset + reader.offset;
    const end = reader.view.byteOffset + reader.view.byteLength;
    return reader.view.buffer.slice(start, end);
};
const readWorldKillCount = (reader, message) => {
    const killCount = reader.uint16LE();
    if (killCount > 10_000 || killCount * 8 > reader.remaining) {
        throw new RangeError(message);
    }
    return killCount;
};
const recordKill = (state, playerName) => {
    if (!playerName || state.killedPlayers.has(playerName)) return;
    state.killedPlayers.add(playerName);
    state.emit('kill', { name: playerName });
};
const syncPlayState = (state, playing) => {
    const isPlaying = Boolean(playing);
    if (state.lastPlayState !== isPlaying) {
        state.lastPlayState = isPlaying;
        state.emit('play-state', isPlaying);
    }
};
const isSigFixConnectionOpen = (connection) =>
    Boolean(connection?.handshake && connection?.ws?.readyState === WebSocket.OPEN);
const decodeCommonPacket = (handler, opcode, reader) => {
    switch (opcode) {
        case OPCODE.border:
            handler.onBorderPacket(readWorldBorder(reader));
            return true;
        case OPCODE.chat:
            handler.emit('chat', readChatMessage(reader));
            return true;
        case OPCODE.leaderboardText:
            handler.leaderboard.decodeText(reader);
            return true;
        case OPCODE.leaderboardFfa:
            if (handler.emitRawLeaderboard) {
                handler.emit('leaderboard', remainingBuffer(reader));
            }
            handler.leaderboard.decodePosition(reader);
            return true;
        case OPCODE.passwordRequired:
            handler.emit('password-required');
            return true;
        case OPCODE.stats: {
            handler.onStatsPacket(reader);
            return true;
        }
        default:
            return false;
    }
};
class NativeProtocol extends Emitter {
    constructor(socket, resources, logger) {
        super();
        this.socket = socket;
        this.resources = resources;
        this.logger = logger;
        this.opcodes = new OpcodeMap();
        this.owned = new Set();
        this.cells = new Map();
        this.border = null;
        this.latency = null;
        this.playerCount = null;
        this.statsPingStarted = null;
        this.movementOverride = null;
        this.killedPlayers = new Set();
        this.leaderboard = new LeaderboardTracker((type, payload) => this.emit(type, payload));
        this.rawSend = socket.send.bind(socket);
        this.snapshotCache = null;
        this.cachedPosition = null;
        this.snapshotDirty = true;
        this.lastPlayState = false;
        const protocol = this;
        const sendFacade = function (data) {
            if (protocol.opcodes.ready && (data instanceof ArrayBuffer || ArrayBuffer.isView(data))) {
                const view =
                    data instanceof Uint8Array
                        ? data
                        : ArrayBuffer.isView(data)
                          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                          : new Uint8Array(data);
                if (view.length > 2 && view[0] === protocol.opcodes.encode(OPCODE.play)) {
                    try {
                        const jsonStr = decoder.decode(view.subarray(1, view.length - 1));
                        const playData = JSON.parse(jsonStr);
                        protocol.emit('play-sent', playData);
                    } catch (error) {
                        protocol.logger.warnOnce('native-play-parse', 'Unable to parse outgoing play payload', error);
                    }
                }
            }
            if (!protocol.movementOverride || !protocol.isMovementPacket(data)) {
                return protocol.rawSend(data);
            }
            const override = protocol.movementOverride;
            let target = { x: override.x, y: override.y };
            if (override.lock === 'horizontal' || override.lock === 'vertical') {
                try {
                    const reader = new PacketReader(data);
                    reader.skip(1);
                    target = applyMovementOverride(override, reader.int32LE(), reader.int32LE());
                } catch {
                    target = { x: override.x, y: override.y };
                }
            }
            return protocol.rawSend(protocol.createMovePacket(target.x, target.y));
        };
        resources.patch(socket, 'send', sendFacade);
        resources.listen(socket, 'open', () => this.emit('open'));
        resources.listen(socket, 'close', (event) => {
            this.owned.clear();
            this.cells.clear();
            this.killedPlayers.clear();
            this.snapshotCache = null;
            this.snapshotDirty = true;
            this.leaderboard.finish();
            this.emit('close', event);
        });
        resources.listen(socket, 'error', (event) => this.emit('error', event));
        resources.listen(socket, 'message', (event) => this.handleMessage(event));
    }
    get connected() {
        return this.socket.readyState === WebSocket.OPEN;
    }
    invalidateSnapshot() {
        this.snapshotDirty = true;
    }
    sendPlay(data) {
        if (!this.canSend()) return false;
        this.emit('play-sent', data);
        const payload = encoder.encode(JSON.stringify(data));
        const packet = new PacketWriter(payload.byteLength + 2).uint8(this.opcodes.encode(OPCODE.play)).bytes(payload).uint8(0).buffer();
        return this.send(packet);
    }
    sendChat(message) {
        if (!this.canSend()) return false;
        const payload = encoder.encode(String(message));
        const packet = new PacketWriter(payload.byteLength + 3)
            .uint8(this.opcodes.encode(OPCODE.chat))
            .uint8(0)
            .bytes(payload)
            .uint8(0)
            .buffer();
        return this.send(packet);
    }
    sendMove(x, y) {
        if (!this.canSend()) return false;
        const target = applyMovementOverride(this.movementOverride, x, y);
        return this.send(this.createMovePacket(target.x, target.y));
    }
    createMovePacket(x, y) {
        const int32 = (value) => clamp(Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0, -0x80000000, 0x7fffffff);
        return new PacketWriter(13).uint8(this.opcodes.encode(OPCODE.move)).int32LE(int32(x)).int32LE(int32(y)).uint32LE(0).buffer();
    }
    isMovementPacket(data) {
        if (!this.opcodes.ready) return false;
        try {
            const reader = new PacketReader(data);
            return reader.remaining === 13 && reader.uint8() === this.opcodes.encode(OPCODE.move);
        } catch {
            return false;
        }
    }
    setMovementOverride(position) {
        this.movementOverride = position;
    }
    sendAction(action) {
        if (!this.canSend()) return false;
        const opcode = {
            split: OPCODE.split,
            eject: OPCODE.eject,
            qDown: OPCODE.qDown,
            qUp: OPCODE.qUp,
        }[action];
        if (opcode === undefined) return false;
        return this.send(Uint8Array.of(this.opcodes.encode(opcode)));
    }
    sendStatsPing() {
        if (!this.canSend()) return false;
        this.statsPingStarted = performance.now();
        return this.send(Uint8Array.of(this.opcodes.encode(OPCODE.stats)));
    }
    send(packet) {
        if (!this.canSend()) return false;
        try {
            this.rawSend(packet);
            return true;
        } catch (error) {
            this.logger.warnOnce('native-send', 'Unable to send a game packet', error);
            return false;
        }
    }
    canSend() {
        return this.opcodes.ready && this.connected;
    }
    handleMessage(event) {
        if (!(event.data instanceof ArrayBuffer)) return;
        try {
            const reader = new PacketReader(event.data);
            if (!this.opcodes.ready) {
                this.acceptHandshake(reader);
                return;
            }
            const opcode = this.opcodes.decode(reader.uint8());
            this.emit('packet', { opcode, buffer: event.data });
            this.decode(opcode, reader);
        } catch (error) {
            this.logger.warnOnce(`native-packet-${event.data.byteLength}`, 'Unable to inspect a game packet', error);
        }
    }
    acceptHandshake(reader) {
        const protocol = reader.utf8z(64);
        if (protocol !== 'SIG 0.0.1' || reader.remaining !== 256) {
            throw new RangeError('Invalid Sigmally handshake');
        }
        const permutation = new Uint8Array(reader.view.buffer, reader.view.byteOffset + reader.offset, reader.remaining);
        this.opcodes.accept(permutation);
        this.emit('handshake');
    }
    decode(opcode, reader) {
        if (decodeCommonPacket(this, opcode, reader)) return;
        switch (opcode) {
            case OPCODE.ownedCell: {
                const id = reader.uint32LE();
                const wasPlaying = this.owned.size > 0;
                this.owned.add(id);
                this.snapshotDirty = true;
                this.emit('owned-cell', { id, split: wasPlaying });
                syncPlayState(this, true);
                break;
            }
            case 0x12:
                this.owned.clear();
                this.cells.clear();
                this.snapshotDirty = true;
                this.resetMatchTracking();
                this.emit('cells-cleared');
                syncPlayState(this, false);
                break;
            case 0x14:
                this.owned.clear();
                this.snapshotDirty = true;
                this.resetMatchTracking();
                syncPlayState(this, false);
                break;
            case OPCODE.move:
                this.decodeWorld(reader);
                break;
        }
    }
    resetMatchTracking() {
        this.killedPlayers.clear();
        this.leaderboard.finish();
    }
    decodeWorld(reader) {
        const killCount = readWorldKillCount(reader, 'Invalid world kill count');
        for (let index = 0; index < killCount; index += 1) {
            const killerId = reader.uint32LE();
            const killedId = reader.uint32LE();
            this.trackKill(killerId, killedId);
            this.cells.delete(killedId);
            this.owned.delete(killedId);
        }
        let cellCount = 0;
        const now = performance.now();
        while (true) {
            const id = reader.uint32LE();
            if (id === 0) break;
            if (++cellCount > 100_000) throw new RangeError('Invalid world cell count');
            const x = reader.int16LE();
            const y = reader.int16LE();
            const radius = reader.uint16LE();
            const flags = reader.uint8();
            reader.skip(3);
            const clan = reader.utf8z();
            const existing = this.cells.get(id);
            let color = existing?.color ?? null;
            let skin = existing?.skin ?? '';
            let name = existing?.name ?? '';
            if (flags & 0x02) color = [reader.uint8(), reader.uint8(), reader.uint8()];
            if (flags & 0x04) skin = reader.utf8z();
            if (flags & 0x08) name = reader.utf8z();
            const eject = Boolean(flags & 0x20);
            const pellet = radius <= 40 && !eject;
            let ox = x;
            let oy = y;
            let os = radius;
            if (existing && existing.updatedAt) {
                const elapsed = Math.max(0, Math.min(120, now - existing.updatedAt));
                const progress = elapsed / 120;
                ox = existing.ox + (existing.nx - existing.ox) * progress;
                oy = existing.oy + (existing.ny - existing.oy) * progress;
                os = existing.os + (existing.ns - existing.os) * progress;
            }
            if (existing) {
                existing.ox = ox;
                existing.oy = oy;
                existing.os = os;
                existing.nx = x;
                existing.ny = y;
                existing.ns = radius;
                existing.updatedAt = now;
                existing.x = x;
                existing.y = y;
                existing.radius = radius;
                existing.flags = flags;
                existing.clan = clan;
                existing.color = color;
                existing.skin = skin;
                existing.name = name;
                existing.eject = eject;
                existing.pellet = pellet;
            } else {
                this.cells.set(id, {
                    id,
                    ox,
                    oy,
                    os,
                    nx: x,
                    ny: y,
                    ns: radius,
                    updatedAt: now,
                    x,
                    y,
                    radius,
                    flags,
                    clan,
                    color,
                    skin,
                    name,
                    eject,
                    pellet,
                });
            }
        }
        const deleteCount = reader.uint16LE();
        if (deleteCount > 100_000 || deleteCount * 4 > reader.remaining) {
            throw new RangeError('Invalid world delete count');
        }
        for (let index = 0; index < deleteCount; index += 1) {
            const id = reader.uint32LE();
            this.cells.delete(id);
            this.owned.delete(id);
        }
        this.snapshotDirty = true;
        const snapshot = this.worldSnapshot();
        this.emit('world-update', snapshot);
        syncPlayState(this, snapshot.playing);
    }
    trackKill(killerId, killedId) {
        if (!this.owned.has(killerId)) return;
        const killedCell = this.cells.get(killedId);
        if (!killedCell || killedCell.eject || killedCell.pellet) return;
        if (this.owned.has(killedId)) return;
        recordKill(this, killedCell.name);
    }
    worldSnapshot() {
        if (!this.snapshotDirty && this.snapshotCache) return this.snapshotCache;
        let score = 0;
        let x = 0;
        let y = 0;
        let count = 0;
        for (const id of this.owned) {
            const cell = this.cells.get(id);
            if (!cell || (!this.owned.has(id) && (cell.pellet || cell.eject))) continue;
            score += (cell.radius * cell.radius) / 100;
            x += cell.x;
            y += cell.y;
            count += 1;
        }
        let position = null;
        if (count > 0) {
            if (!this.cachedPosition) {
                this.cachedPosition = { x: x / count, y: y / count };
            } else {
                this.cachedPosition.x = x / count;
                this.cachedPosition.y = y / count;
            }
            position = this.cachedPosition;
        }
        if (!this.snapshotCache) {
            this.snapshotCache = {
                playing: count > 0,
                position,
                score,
                ownedCount: count,
            };
        } else {
            this.snapshotCache.playing = count > 0;
            this.snapshotCache.position = position;
            this.snapshotCache.score = score;
            this.snapshotCache.ownedCount = count;
        }
        this.snapshotDirty = false;
        return this.snapshotCache;
    }
    onBorderPacket(border) {
        this.border = border;
        this.emit('border', this.border);
    }
    onStatsPacket(reader) {
        const stats = readStatsPacket(reader);
        if (stats === null) return;
        if (Number.isFinite(stats?.playing)) this.playerCount = stats.playing;
        if (this.statsPingStarted !== null) {
            this.latency = performance.now() - this.statsPingStarted;
            this.statsPingStarted = null;
        }
        this.emit('stats', { ...stats, latency: this.latency });
    }
    destroy() {
        this.owned.clear();
        this.cells.clear();
        this.snapshotCache = null;
        this.snapshotDirty = true;
        this.resources.dispose();
        this.clear();
    }
}

class SigWsHandler {
    constructor() {
        this.handleMessage = this.handleMessage.bind(this);
        this.sendPacket = this.sendPacket.bind(this);
    }
    sendPacket() {}
    handleMessage(event) {
        SigWsHandler.consumer?.(event?.data);
    }
}
SigWsHandler.consumer = null;
class NativeHostAdapter extends HostAdapter {
    constructor(resources, logger) {
        super('native', resources, logger);
        this.socket = null;
        this.protocol = null;
        this.originalWebSocket = window.WebSocket;
        this.seenSockets = new WeakSet();
        this.socketGeneration = 0;
        this.captureGameSockets = true;
        this.started = false;
    }
    start() {
        if (this.started) return;
        this.started = true;
        const adapter = this;
        const NativeWebSocket = this.originalWebSocket;
        const WebSocketObserver = new Proxy(NativeWebSocket, {
            construct(target, args, newTarget) {
                if (adapter.isSigFixProbe(args[0])) new SigWsHandler();
                const socket = Reflect.construct(target, args, newTarget);
                if (adapter.captureGameSockets && adapter.isGameSocketUrl(args[0])) adapter.attach(socket);
                return socket;
            },
        });
        this.resources.patch(window, 'WebSocket', WebSocketObserver);
    }
    isGameSocketUrl(value) {
        if (typeof value !== 'string' && !(value instanceof URL)) return false;
        try {
            const url = new URL(String(value), location.href);
            return ['ws:', 'wss:'].includes(url.protocol) && (url.hostname === 'sigmally.com' || url.hostname.endsWith('.sigmally.com'));
        } catch {
            return false;
        }
    }
    isSigFixProbe(value) {
        if (value === 'wss://255.255.255.255/sigmally.com?sigfix') return true;
        if (!isObject(value) || typeof value.includes !== 'function') return false;
        try {
            return value.includes('sigmally.com') === false && String(value).includes('255.255.255.255/sigmally.com?sigfix');
        } catch {
            return false;
        }
    }
    attach(socket) {
        if (this.seenSockets.has(socket)) return;
        this.seenSockets.add(socket);
        this.protocol?.destroy();
        this.socket = socket;

        const onMessageDesc = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage');
        let activeOnMessage = null;
        Object.defineProperty(socket, 'onmessage', {
            configurable: true,
            enumerable: true,
            get() {
                return activeOnMessage;
            },
            set(handler) {
                if (typeof handler === 'function') {
                    activeOnMessage = function (event) {
                        try {
                            return handler.call(this, event);
                        } catch (error) {
                            if (error instanceof TypeError && error.message?.includes('destroy')) {
                                return;
                            }
                            throw error;
                        }
                    };
                } else {
                    activeOnMessage = handler;
                }
                if (onMessageDesc?.set) {
                    onMessageDesc.set.call(socket, activeOnMessage);
                }
            },
        });

        const generation = ++this.socketGeneration;
        const scope = this.resources.child(`socket-${generation}`);
        this.protocol = new NativeProtocol(socket, scope, this.logger);
        for (const type of PROTOCOL_EVENTS) {
            scope.add(
                this.protocol.on(type, (payload) => {
                    if (generation === this.socketGeneration && this.captureGameSockets) this.emit(type, payload);
                })
            );
        }
        this.emit('socket', socket);
    }
    stopGameCapture() {
        this.captureGameSockets = false;
        this.protocol?.destroy();
        this.protocol = null;
        this.socket = null;
    }
    isReady() {
        return Boolean(this.protocol?.opcodes.ready && this.protocol.connected);
    }
    snapshot() {
        const world = this.protocol?.worldSnapshot() ?? {
            playing: false,
            position: null,
            score: 0,
            ownedCount: 0,
        };
        return {
            connected: this.protocol?.connected ?? false,
            playing: world.playing,
            selectedView: null,
            position: world.position,
            score: world.score,
            ownedCount: world.ownedCount,
            border: this.protocol?.border ?? null,
            latency: this.protocol?.latency ?? null,
            playerCount: this.protocol?.playerCount ?? null,
        };
    }
    ownedIds() {
        return new Set(this.protocol?.owned ?? []);
    }
    isRespawnable() {
        return Boolean(this.isReady() && this.snapshot().score < 5_500);
    }
    respawnCooldownRemaining() {
        return 0;
    }
    topLeader() {
        return this.protocol?.leaderboard?.topLeader ?? null;
    }
    localClan() {
        const protocol = this.protocol;
        if (!protocol) return '';
        for (const id of protocol.owned) {
            const clan = protocol.cells.get(id)?.clan;
            if (clan) return clan;
        }
        return '';
    }
    viewportCells() {
        const protocol = this.protocol;
        if (!protocol) return [];
        const out = [];
        for (const [id, cell] of protocol.cells) {
            if (protocol.owned.has(id) || cell.pellet || cell.eject) continue;
            out.push({ x: cell.x, y: cell.y, name: cell.name || '', clan: cell.clan || '' });
        }
        return out;
    }
    sendPlay(data) {
        return this.protocol?.sendPlay(data) ?? false;
    }
    sendChat(message) {
        return this.protocol?.sendChat(message) ?? false;
    }
    sendMove(x, y) {
        return this.protocol?.sendMove(x, y) ?? false;
    }
    sendAction(action) {
        return this.protocol?.sendAction(action) ?? false;
    }
    sendStatsPing() {
        return this.protocol?.sendStatsPing() ?? false;
    }
    setMovementOverride(position) {
        this.protocol?.setMovementOverride(position);
    }
}
class SigFixHostAdapter extends HostAdapter {
    constructor(resources, logger, api) {
        super('sigfix', resources, logger);
        this.api = api;
        this.movementOverride = null;
        this.bridgeConsumer = (data) => this.handleBridgedPacket(data);
        this.leaderboard = new LeaderboardTracker((type, payload) => this.emit(type, payload));
        this.killedPlayers = new Set();
        this.lastOwnedCount = 0;
        this.lastPlayState = false;
        this.emitRawLeaderboard = true;
        this.snapshotCache = null;
        this.snapshotDirty = true;
    }
    isReady() {
        if (!HostResolver.isSigFixApi(this.api)) return false;
        return isSigFixConnectionOpen(this.api.net.connections.get(this.api.world.selected));
    }
    invalidateSnapshot() {
        this.snapshotDirty = true;
    }
    onBorderPacket(border) {
        this.invalidateSnapshot();
        this.emit('border', border);
    }
    onStatsPacket(reader) {
        this.invalidateSnapshot();
        const stats = readStatsPacket(reader);
        if (stats === null) return;
        const snapshot = this.snapshot();
        if (Number.isFinite(snapshot.latency) && snapshot.latency >= 0) {
            stats.latency = snapshot.latency;
        }
        this.emit('stats', stats);
    }
    runReadyAction(logKey, logMessage, action) {
        if (!this.isReady()) return false;
        try {
            return action() !== false;
        } catch (error) {
            this.logger.warnOnce(logKey, logMessage, error);
            return false;
        }
    }
    start() {
        const adapter = this;
        const originalMove = this.api.net.move;
        const moveFacade = function (view, x, y) {
            if (adapter.movementOverride && view === adapter.api.world.selected) {
                const target = applyMovementOverride(adapter.movementOverride, x, y);
                return originalMove.call(this, view, target.x, target.y);
            }
            return originalMove.call(this, view, x, y);
        };
        this.resources.patch(this.api.net, 'move', moveFacade);
        const originalPlay = this.api.net.play;
        const playFacade = function (view, data) {
            adapter.emit('play-sent', data);
            return originalPlay.call(this, view, data);
        };
        this.resources.patch(this.api.net, 'play', playFacade);
        this.lastOwnedCount = this.snapshot().ownedCount;
        // New SigFixes versions can deliver decoded packets directly. Older versions
        // continue to use the SigWsHandler probe below until they migrate.
        if (typeof this.api.net.subscribePackets === 'function') {
            let active = true;
            try {
                const unsubscribe = this.api.net.subscribePackets((data) => {
                    if (active) this.bridgeConsumer(data);
                });
                if (typeof unsubscribe === 'function') {
                    this.resources.add(() => {
                        active = false;
                        unsubscribe();
                    });
                    return;
                }
                active = false;
                this.logger.warnOnce('sigfix-packet-subscription', 'SigFixes packet subscription did not return cleanup');
            } catch (error) {
                active = false;
                this.logger.warnOnce('sigfix-packet-subscription', 'SigFixes packet subscription failed', error);
            }
        }
        SigWsHandler.consumer = this.bridgeConsumer;
        this.resources.add(() => {
            if (SigWsHandler.consumer === this.bridgeConsumer) SigWsHandler.consumer = null;
        });
    }
    handleBridgedPacket(data) {
        if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return;
        try {
            const reader = new PacketReader(data);
            const opcode = reader.uint8();
            this.emit('packet', { opcode, buffer: data });
            if (decodeCommonPacket(this, opcode, reader)) return;
            switch (opcode) {
                case OPCODE.move:
                    this.invalidateSnapshot();
                    this.decodeBridgeWorld(reader);
                    break;
                case OPCODE.ownedCell: {
                    this.invalidateSnapshot();
                    const id = reader.uint32LE();
                    const snapshot = this.snapshot();
                    const split = this.lastOwnedCount > 0 && snapshot.ownedCount > this.lastOwnedCount;
                    this.emit('owned-cell', { id, split });
                    syncPlayState(this, snapshot.playing);
                    this.lastOwnedCount = snapshot.ownedCount;
                    break;
                }
                case 0x12:
                    this.invalidateSnapshot();
                    this.lastOwnedCount = 0;
                    this.emit('cells-cleared');
                    syncPlayState(this, false);
                    break;
                case 0x14:
                    this.invalidateSnapshot();
                    this.killedPlayers.clear();
                    this.lastOwnedCount = 0;
                    this.leaderboard.finish();
                    syncPlayState(this, false);
                    break;
            }
        } catch (error) {
            this.logger.warnOnce('sigfix-packet-bridge', 'Unable to inspect a SigFix packet', error);
        }
    }
    ownedIds() {
        const ids = new Set();
        for (const vision of this.api.world.views.values()) {
            const owned = vision?.owned;
            if (!owned) continue;
            for (const id of owned) ids.add(id);
        }
        return ids;
    }
    selectedOwnedIds() {
        return new Set(this.api.world?.views?.get?.(this.api.world?.selected)?.owned ?? []);
    }
    selectedScore() {
        const v = this.api.world?.selected;
        const s = Number(this.api.world?.score?.(v));
        return Number.isFinite(s) && s > 0 ? s : 0;
    }
    isRespawnable() {
        if (!this.isReady()) return false;
        const view = this.api.world?.selected;
        if (view === undefined || view === this.api.world?.viewId?.spectate) return false;
        if (!this.api.world?.views?.get?.(view)) return false;
        if (typeof this.api.net?.respawnable === 'function') {
            try {
                return Boolean(this.api.net.respawnable(view));
            } catch (error) {
                this.logger.warnOnce('sigfix-respawnable', 'Unable to check SigFix respawnable state', error);
                return false;
            }
        }
        return this.selectedScore() < 5_500;
    }
    playBlockStarted() {
        const view = this.api.world?.selected;
        const connection = this.api.net?.connections?.get?.(view);
        const started = Number(connection?.playBlock?.started);
        return Number.isFinite(started) ? started : 0;
    }
    respawnCooldownRemaining() {
        const view = this.api.world?.selected;
        const connection = this.api.net?.connections?.get?.(view);
        if (!connection?.playBlock) return 0;
        const started = Number(connection.playBlock.started);
        if (!Number.isFinite(started) || started <= 0) return 0;
        return Math.max(0, 750 - (performance.now() - started));
    }
    topLeader() {
        const entry = this.api.world?.views?.get?.(this.api.world?.selected)?.leaderboard?.[0];
        if (entry) {
            if (typeof entry === 'string') return { name: entry.replace(/^\{[^}]*\}/, ''), isSelf: false };
            return {
                name: String(entry.name ?? '').replace(/^\{[^}]*\}/, ''),
                isSelf: Boolean(entry.isSelf ?? entry.isPlayer ?? entry.me),
            };
        }
        return this.leaderboard?.topLeader ?? null;
    }
    localClan() {
        const auxClan = this.api.aux?.userData?.clan;
        if (typeof auxClan === 'string' && auxClan.trim()) return auxClan.trim();
        const view = this.api.world?.selected;
        const owned = this.api.world?.views?.get?.(view)?.owned;
        for (const id of owned ?? []) {
            const cell = this.api.world.cells.get(id);
            if (cell && this.isCellAlive(view, cell) && cell.clan) return cell.clan;
        }
        return '';
    }
    viewportCells() {
        const view = this.api.world?.selected;
        const ownedIds = this.selectedOwnedIds();
        const out = [];
        for (const [id, cell] of this.api.world.cells) {
            if (ownedIds.has(id) || !this.isCellAlive(view, cell)) continue;
            if (cell.tr <= 40) continue;
            const position = this.cellPosition(view, cell);
            if (!position) continue;
            out.push({ x: position.x, y: position.y, name: cell.name || '', clan: cell.clan || '' });
        }
        return out;
    }
    ownedHashes(ownedIds = this.ownedIds()) {
        const hashes = new Set();
        for (const id of ownedIds) {
            const hash = this.api.world.cells.get(id)?.hash;
            if (hash !== undefined && hash !== null) hashes.add(hash);
        }
        return hashes;
    }
    isCellAlive(view, cell) {
        if (!cell) return false;
        if (cell.deadAt) return false;
        const record = cell[view];
        if (record instanceof Float32Array && record.length >= 52) {
            if (!record[48] || record[49]) return false;
        }
        return true;
    }
    cellPosition(view, cell) {
        const legacyFrame = cell?.views?.get?.(view)?.frames?.[0];
        const x = Number(cell?.merged?.nx ?? legacyFrame?.nx ?? cell?.tx);
        const y = Number(cell?.merged?.ny ?? legacyFrame?.ny ?? cell?.ty);
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    }
    averageOwnedPosition(view, owned) {
        let x = 0;
        let y = 0;
        let count = 0;
        for (const id of owned ?? []) {
            const cell = this.api.world.cells.get(id);
            if (!this.isCellAlive(view, cell)) continue;
            const position = this.cellPosition(view, cell);
            if (!position) continue;
            x += position.x;
            y += position.y;
            count += 1;
        }
        return count ? { x: x / count, y: y / count } : null;
    }
    decodeBridgeWorld(reader) {
        const killCount = readWorldKillCount(reader, 'Invalid SigFix world kill count');
        let ownedIds = null;
        let ownedHashes = null;
        if (killCount > 0) {
            ownedIds = this.ownedIds();
            ownedHashes = this.ownedHashes(ownedIds);
        }
        for (let index = 0; index < killCount; index += 1) {
            const killerId = reader.uint32LE();
            const killedId = reader.uint32LE();
            if (!ownedIds?.has(killerId)) continue;
            if (this.api.world.pellets?.has?.(killedId)) continue;
            const killedCell = this.api.world.cells.get(killedId);
            if (!killedCell) continue;
            if (killedCell.hash !== undefined && killedCell.hash !== null && ownedHashes?.has(killedCell.hash)) {
                continue;
            }
            recordKill(this, String(killedCell.name ?? '').trim());
        }
        const snapshot = this.snapshot();
        this.lastOwnedCount = snapshot.ownedCount;
        this.emit('world-update', snapshot);
        syncPlayState(this, snapshot.playing);
    }
    snapshot() {
        const { world, net } = this.api;
        const selected = world.selected;
        const vision = world.views.get(selected);
        const connection = net.connections.get(selected);
        const connected = isSigFixConnectionOpen(connection);
        if (!this.snapshotDirty && this.snapshotCache && this.snapshotCache.selectedView === selected) {
            this.snapshotCache.connected = connected;
            this.snapshotCache.position = this.averageOwnedPosition(selected, vision?.owned);
            return {
                ...this.snapshotCache,
                playing: vision ? this.snapshotCache.playing : false,
                position: this.snapshotCache.position ? { ...this.snapshotCache.position } : null,
                border: this.snapshotCache.border ? { ...this.snapshotCache.border } : null,
            };
        }
        const owned = vision?.owned ?? [];
        let totalOwned = 0;
        let totalScore = 0;
        for (const [viewId, otherVision] of world.views) {
            const otherOwned = otherVision?.owned;
            totalOwned += Array.isArray(otherOwned) ? otherOwned.length : (otherOwned?.size ?? 0);
            const viewScore = Number(world.score(viewId));
            if (Number.isFinite(viewScore) && viewScore > 0) totalScore += viewScore;
        }
        const position = this.averageOwnedPosition(selected, owned);
        const border = vision?.border
            ? {
                  left: vision.border.l,
                  top: vision.border.t,
                  right: vision.border.r,
                  bottom: vision.border.b,
                  width: vision.border.r - vision.border.l,
                  height: vision.border.b - vision.border.t,
              }
            : null;
        this.snapshotCache = {
            connected,
            playing: totalOwned > 0,
            selectedView: selected,
            position,
            score: totalScore,
            ownedCount: totalOwned,
            border,
            latency: Number.isFinite(connection?.latency) ? connection.latency : null,
            playerCount: Number.isFinite(vision?.stats?.playing) ? vision.stats.playing : null,
        };
        this.snapshotDirty = false;
        return {
            ...this.snapshotCache,
            position: this.snapshotCache.position ? { ...this.snapshotCache.position } : null,
            border: this.snapshotCache.border ? { ...this.snapshotCache.border } : null,
        };
    }
    sendPlay(data) {
        return this.runReadyAction('sigfix-send-play', 'Unable to send play through SigFix', () => {
            this.api.net.play(this.api.world.selected, data);
        });
    }
    sendChat(message) {
        return this.runReadyAction('sigfix-send-chat', 'Unable to send chat through SigFix', () => {
            this.api.net.chat(String(message), this.api.world.selected);
        });
    }
    sendMove(x, y) {
        return this.runReadyAction('sigfix-send-move', 'Unable to send movement through SigFix', () => {
            const target = applyMovementOverride(this.movementOverride, x, y);
            this.api.net.move(this.api.world.selected, target.x, target.y);
        });
    }
    sendAction(action) {
        const method = { split: 'split', eject: 'w', qDown: 'qdown', qUp: 'qup' }[action];
        if (!method || typeof this.api.net[method] !== 'function') return false;
        return this.runReadyAction(`sigfix-send-${action}`, 'Unable to send action through SigFix', () => {
            this.api.net[method](this.api.world.selected);
        });
    }
    respawn() {
        return this.runReadyAction('sigfix-respawn', 'Unable to respawn through SigFix API', () => {
            const view = this.api.world?.selected;
            if (view === undefined || view === this.api.world?.viewId?.spectate) return false;
            if (!this.api.world?.views?.get?.(view)) return false;
            const name = typeof this.api.input?.name === 'function' ? this.api.input.name(view) : '';
            const playData = typeof this.api.input?.playData === 'function' ? this.api.input.playData(name, false) : { name, skin: '' };
            if (typeof this.api.net?.respawn === 'function') {
                this.api.net.respawn(view, playData);
                return true;
            }
            if (typeof this.api.net?.play === 'function') {
                if (this.selectedScore() > 0 && typeof this.api.net?.chat === 'function') {
                    this.api.net.chat('/leaveworld', view);
                    this.api.net.play(view, playData);
                    this.resources.timeout(() => {
                        if (!this.isReady() || this.api.world?.selected !== view) return;
                        try {
                            this.api.net.play(view, playData);
                        } catch (error) {
                            this.logger.warnOnce('sigfix-respawn-retry', 'Unable to send delayed SigFix play packet', error);
                        }
                    }, 60);
                    return true;
                }
                this.api.net.play(view, playData);
                return true;
            }
            return false;
        });
    }
    setMovementOverride(position) {
        this.movementOverride = position;
    }
}
class HostResolver extends Emitter {
    constructor(resources, logger) {
        super();
        this.resources = resources;
        this.logger = logger;
        this.adapter = null;
        this.native = null;
        this.started = false;
    }
    static isSigFixApi(value) {
        return (
            isObject(value) &&
            value.world?.views instanceof Map &&
            value.world?.cells instanceof Map &&
            typeof value.world?.score === 'function' &&
            value.net?.connections instanceof Map &&
            ['play', 'chat', 'move', 'split', 'w', 'qdown', 'qup'].every((name) => typeof value.net?.[name] === 'function')
        );
    }
    start() {
        if (this.started) return;
        this.started = true;
        this.native = new NativeHostAdapter(this.resources.child('native'), this.logger);
        this.native.start();
        if (HostResolver.isSigFixApi(window.sigfix)) this.selectSigFix(window.sigfix);
        else this.select(this.native);
        const detection = this.resources.child('sigfix-detection');
        const check = () => {
            if (!window.sigfix) return;
            if (!HostResolver.isSigFixApi(window.sigfix)) {
                this.logger.warnOnce('invalid-sigfix-api', 'Ignoring an incompatible window.sigfix API');
                return;
            }
            this.selectSigFix(window.sigfix);
        };
        detection.interval(check, 500);
        check();
    }
    selectSigFix(api) {
        if (this.adapter?.kind === 'sigfix' && this.adapter.api === api) return;
        this.native?.stopGameCapture();
        if (this.adapter?.kind === 'sigfix') this.adapter.destroy();
        const sigfix = new SigFixHostAdapter(this.resources.child('sigfix'), this.logger, api);
        sigfix.start();
        this.select(sigfix);
    }
    select(adapter) {
        if (this.adapter === adapter) return;
        if (this.adapter && this.adapter !== this.native && !this.adapter.resources.disposed) this.adapter.destroy();
        this.adapter = adapter;
        this.emit('change', adapter);
    }
    destroy() {
        this.resources.children.get('sigfix-detection')?.dispose();
        if (this.adapter && this.adapter !== this.native) this.adapter.destroy();
        this.native?.destroy();
        this.native = null;
        this.adapter = null;
        this.started = false;
        this.clear();
    }
}
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
// ~ SigMod backend transport and optional browser dependencies                        ~
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
class BackendClient extends Emitter {
    constructor(app) {
        super();
        this.app = app;
        this.resources = app.resources.child('backend');
        this.socket = null;
        this.reconnectAttempts = 0;
        this.closedByClient = false;
        this.generation = 0;
        this.connectedCount = 0;
        this.updateRequired = false;
        this.pingStarted = null;
    }
    connect() {
        if (this.updateRequired) return;
        if (this.socket && [WebSocket.CONNECTING, WebSocket.OPEN].includes(this.socket.readyState)) return;
        this.closedByClient = false;
        const generation = ++this.generation;
        const socketScope = this.resources.child(`socket-${generation}`);
        const socket = new WebSocket(ENDPOINTS.socket);
        socket.binaryType = 'arraybuffer';
        this.socket = socket;
        socketScope.listen(socket, 'open', () => {
            if (generation !== this.generation) return;
            this.connectedCount += 1;
            this.reconnectAttempts = 0;
            this.app.state.backend.connected = true;
            this.app.state.backend.authNonce = null;
            this.send('version', BUILD.serverVersion);
            this.send('server-changed', getGameMode());
            const currentNick = document.querySelector(SELECTORS.nickname)?.value?.trim() || this.app.state.nickname;
            if (currentNick) {
                this.app.state.nickname = currentNick;
                this.send('update-nick', currentNick);
            }
            this.emit('open');
        });
        socketScope.listen(socket, 'message', (event) => {
            if (generation === this.generation) this.handleMessage(event.data);
        });
        socketScope.listen(socket, 'error', (event) => {
            if (generation === this.generation) this.emit('error', event);
        });
        socketScope.listen(socket, 'close', (event) => {
            if (generation === this.generation) {
                this.app.state.backend.connected = false;
                this.app.state.backend.authNonce = null;
                this.emit('close', event);
                if (!this.closedByClient && !this.updateRequired) this.scheduleReconnect();
            }
            socketScope.dispose();
        });
    }
    scheduleReconnect() {
        const reconnect = this.resources.child('reconnect');
        reconnect.dispose();
        const next = this.resources.child('reconnect');
        const exponential = TIMING.backendReconnectBase * 2 ** this.reconnectAttempts;
        const delay = Math.min(TIMING.backendReconnectMax, exponential);
        this.reconnectAttempts += 1;
        next.timeout(() => {
            next.dispose();
            this.connect();
        }, delay);
    }
    disconnect() {
        this.closedByClient = true;
        this.generation += 1;
        this.resources.children.get('reconnect')?.dispose();
        const socket = this.socket;
        this.socket = null;
        this.app.state.backend.connected = false;
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'SigMod stopped');
    }
    send(type, content) {
        const envelope = isObject(type) ? type : { type, content };
        if (!envelope.type || this.socket?.readyState !== WebSocket.OPEN) return false;
        try {
            if (envelope.type === 'get-ping' || envelope.type === 'ping') this.pingStarted = performance.now();
            this.socket.send(encoder.encode(JSON.stringify(envelope)));
            return true;
        } catch (error) {
            this.app.logger.warnOnce('backend-send', 'Unable to send a backend message', error);
            return false;
        }
    }
    handleMessage(data) {
        let envelope;
        try {
            if (typeof data === 'string') envelope = JSON.parse(data);
            else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) envelope = JSON.parse(decoder.decode(data));
        } catch (error) {
            this.app.logger.warnOnce('backend-message', 'Unable to parse a backend message', error);
            return;
        }
        if (!isObject(envelope) || typeof envelope.type !== 'string') return;
        if (envelope.type === 'sid') {
            this.app.state.backend.sid = envelope.content;
        } else if (envelope.type === 'auth-challenge') {
            this.app.state.backend.authNonce = envelope.content;
            this.emit('auth-required', this.app.state.backend.sid);
        } else if (envelope.type === 'ping' && this.pingStarted !== null) {
            this.app.state.backend.latency = performance.now() - this.pingStarted;
            this.pingStarted = null;
        } else if (envelope.type === 'update-available') {
            this.updateRequired = true;
        }
        this.emit(envelope.type, envelope.content);
    }
    destroy() {
        this.disconnect();
        this.resources.dispose();
        this.clear();
    }
}
