import type { AppleTV } from '@basmilius/apple-sdk' with { 'resolution-mode': 'import' };

import {
	emptyAppleTvSnapshot,
	type AppleTvApp,
	type AppleTvArtwork,
	type AppleTvPlaybackState,
	type AppleErrorCode,
	type AppleTvConnectionStatus,
	type AppleTvPowerCommand,
	type AppleTvRemoteCommand,
	type AppleTvSnapshot,
} from '../../domain/appleTv';
import type { PairingCredentials } from '../../security/pairingCredentialStore';
import type { DiscoveredAppleTv } from './discoveryTypes';
import { toSdkDiscoveryResult } from './sdkConversion';

/** Adapter-facing normalized backend callbacks. */
export interface AppleTvBackendCallbacks {
	/** Receives protocol-independent scalar state. */
	onSnapshot(snapshot: AppleTvSnapshot): void;
	/** Receives independent protocol health. */
	onConnection(status: AppleTvConnectionStatus): void;
	/** Receives changed cover artwork, or `null` when the current item has none. */
	onArtwork(artwork: AppleTvArtwork | null): void;
}

/** Requested artwork edge length in pixels; the SDK keeps the aspect ratio. */
export const ARTWORK_SIZE = 600;

/** Upper bound for inline artwork bytes before base64 encoding. */
export const MAX_ARTWORK_BYTES = 512 * 1024;

/** Image types accepted for inline `data:` URLs. */
const ARTWORK_MIME_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** Project-owned view of one SDK artwork result. */
export interface ArtworkSource {
	/** Direct artwork URL, if the item provides one. */
	readonly url: string | null;
	/** Raw image bytes, if the item embeds them. */
	readonly data: Uint8Array | null;
	/** Declared MIME type of the raw bytes. */
	readonly mimeType: string;
}

/** Stable backend error without raw protocol details. */
export class AppleTvBackendError extends Error {
	/**
	 * Creates one normalized backend error.
	 *
	 * @param code - Stable public error code.
	 */
	public constructor(public readonly code: AppleErrorCode) {
		super(code);
		this.name = 'AppleTvBackendError';
	}
}

/** Narrow facade around one SDK Apple TV instance. */
export class AppleTvBackend {
	private device: AppleTV | undefined;
	private hasCompanion = false;
	private stopping = false;
	private snapshot = emptyAppleTvSnapshot();
	/** Incremented per request and on disposal so late artwork results are dropped. */
	private artworkGeneration = 0;
	/** Identity of the item whose artwork was last requested. */
	private artworkTrackKey: string | undefined;
	/** Last cover value handed to the adapter, for change suppression. */
	private publishedCover: string | undefined;

	/**
	 * Creates one target facade.
	 *
	 * @param target - Current correlated target.
	 * @param callbacks - Normalized adapter callbacks.
	 */
	public constructor(
		private target: DiscoveredAppleTv,
		private readonly callbacks: AppleTvBackendCallbacks,
	) {}

	/**
	 * Updates non-durable service endpoints after every discovery.
	 *
	 * @param target - Newly correlated target with the same stable ID.
	 */
	public updateTarget(target: DiscoveredAppleTv): void {
		if (target.deviceId !== this.target.deviceId) {
			throw new AppleTvBackendError('not_discovered');
		}
		this.target = target;
		if (this.device !== undefined) {
			this.device.discoveryResult = toSdkDiscoveryResult(target.airplay);
			if (this.device.companionLink !== undefined && target.companionLink !== undefined) {
				this.device.companionLink.discoveryResult = toSdkDiscoveryResult(target.companionLink);
			}
		}
	}

	/**
	 * Connects both available protocols using persisted credentials.
	 *
	 * @param credentials - Validated long-term credentials.
	 */
	public async connect(credentials: PairingCredentials): Promise<void> {
		if (this.device?.airplay.isConnected) {
			this.publishConnection();
			return;
		}
		this.stopping = false;
		this.callbacks.onConnection({
			state: 'connecting',
			online: false,
			airplay: false,
			companion: false,
		});

		try {
			if (this.device === undefined || this.hasCompanion !== (this.target.companionLink !== undefined)) {
				await this.disposeDevice();
				await this.createDevice();
			}
			await this.device?.connect(credentials);
			if (!this.device?.airplay.isConnected) {
				throw new AppleTvBackendError('protocol_error');
			}
			this.snapshot.powerState = (await this.device.power?.getState().catch(() => 'unknown')) ?? 'unknown';
			this.publishSnapshot();
			this.publishConnection();
		} catch (error) {
			await this.disposeDevice();
			const normalized = normalizeBackendError(error);
			this.callbacks.onConnection({
				state: 'unavailable',
				online: false,
				airplay: false,
				companion: false,
				error: normalized.code,
			});
			throw normalized;
		}
	}

	/**
	 * Serializes one capability-checked remote command.
	 *
	 * @param command - Normalized public command.
	 */
	public async executeRemote(command: AppleTvRemoteCommand): Promise<void> {
		const device = this.device;
		if (device === undefined || !device.airplay.isConnected) {
			throw new AppleTvBackendError('not_connected');
		}
		try {
			if (command === 'powerOn' || command === 'powerOff') {
				if (!this.snapshot.capabilities.power || device.power === undefined) {
					throw new AppleTvBackendError('unsupported');
				}
				await executePowerCommand(device.power, command);
				return;
			}
			if (!this.snapshot.capabilities.remote) {
				throw new AppleTvBackendError('unsupported');
			}
			await device.remote[command]();
		} catch (error) {
			throw normalizeBackendError(error);
		}
	}

	/**
	 * Sets absolute Apple TV volume after runtime validation.
	 *
	 * @param percent - Finite public volume from 0 through 100.
	 */
	public async setVolume(percent: number): Promise<void> {
		const device = this.device;
		if (device === undefined || !device.airplay.isConnected) {
			throw new AppleTvBackendError('not_connected');
		}
		if (!this.snapshot.capabilities.volume || !Number.isFinite(percent) || percent < 0 || percent > 100) {
			throw new AppleTvBackendError('unsupported');
		}
		try {
			await device.volume.set(percent / 100);
		} catch (error) {
			throw normalizeBackendError(error);
		}
	}

	/** Returns the current launchable-app catalog through Companion Link. */
	public async listApps(): Promise<AppleTvApp[]> {
		const apps = this.connectedApps();
		try {
			return normalizeLaunchableApps(await apps.list());
		} catch (error) {
			throw normalizeBackendError(error);
		}
	}

	/**
	 * Launches one app by its validated bundle identifier through Companion Link.
	 *
	 * @param bundleId - Validated application bundle identifier.
	 */
	public async launchApp(bundleId: string): Promise<void> {
		const apps = this.connectedApps();
		try {
			await apps.launch(bundleId);
		} catch (error) {
			throw normalizeBackendError(error);
		}
	}

	/**
	 * Opens one validated URL through Companion Link without retaining it.
	 *
	 * @param url - Validated universal link or application-specific URL.
	 */
	public async openUrl(url: string): Promise<void> {
		const apps = this.connectedApps();
		try {
			await apps.openUrl(url);
		} catch (error) {
			throw normalizeBackendError(error);
		}
	}

	/** Disconnects protocols and removes every external event listener. */
	public async disconnect(): Promise<void> {
		this.stopping = true;
		await this.disposeDevice();
		this.callbacks.onConnection({
			state: 'unavailable',
			online: false,
			airplay: false,
			companion: false,
		});
	}

	/** Creates and subscribes one fresh SDK device. */
	private async createDevice(): Promise<void> {
		const sdk = await import('@basmilius/apple-sdk');
		const device = new sdk.AppleTV({
			airplay: toSdkDiscoveryResult(this.target.airplay),
			companionLink:
				this.target.companionLink === undefined ? undefined : toSdkDiscoveryResult(this.target.companionLink),
		});
		this.hasCompanion = this.target.companionLink !== undefined;
		this.device = device;

		device.on('disconnected', (unexpected: boolean) => {
			if (!this.stopping) {
				this.callbacks.onConnection({
					state: unexpected ? 'recovering' : 'unavailable',
					online: false,
					airplay: false,
					companion: device.companionLink?.isConnected ?? false,
					error: unexpected ? 'protocol_error' : undefined,
				});
			}
		});
		device.on('power', (state: string) => {
			this.snapshot.powerState = state;
			this.publishSnapshot();
		});
		device.state.on('nowPlayingChanged', () => this.publishSnapshot());
		device.state.on('playbackStateChanged', () => this.publishSnapshot());
		device.state.on('volumeChanged', () => this.publishSnapshot());
		device.state.on('volumeMutedChanged', () => this.publishSnapshot());
		device.state.on('activeAppChanged', () => this.publishSnapshot());
		device.state.on('supportedCommandsChanged', () => this.publishSnapshot());
		device.state.on('artworkChanged', () => this.refreshArtwork(true));
	}

	/**
	 * Requests artwork for the current item and publishes it when it changed.
	 *
	 * @param force - Re-request even if the item identity is unchanged (artwork update event).
	 */
	private refreshArtwork(force: boolean): void {
		const device = this.device;
		if (device === undefined) {
			return;
		}
		const snapshot = this.snapshot;
		const trackKey = [snapshot.title, snapshot.artist, snapshot.album, snapshot.appBundleId].join('\u0000');
		if (!force && trackKey === this.artworkTrackKey) {
			return;
		}
		this.artworkTrackKey = trackKey;
		const generation = ++this.artworkGeneration;
		if (snapshot.title === '' && snapshot.album === '') {
			this.publishArtwork(null);
			return;
		}
		Promise.resolve()
			.then(() => device.artwork.get(ARTWORK_SIZE, -1))
			.then(
				result => {
					if (generation === this.artworkGeneration && this.device === device) {
						this.publishArtwork(normalizeArtwork(result));
					}
				},
				() => {
					// Artwork is optional metadata; keep the last published cover on transient failures.
				},
			);
	}

	/**
	 * Hands changed artwork to the adapter.
	 *
	 * @param artwork - Normalized artwork, or `null` when none is available.
	 */
	private publishArtwork(artwork: AppleTvArtwork | null): void {
		const cover = artwork?.cover ?? '';
		if (cover === this.publishedCover) {
			return;
		}
		this.publishedCover = cover;
		this.callbacks.onArtwork(artwork);
	}

	/** Captures current SDK getters as normalized scalars. */
	private publishSnapshot(): void {
		const device = this.device;
		if (device === undefined) {
			return;
		}
		const capabilities = device.capabilities;
		const state = device.state;
		const remoteAvailable = capabilities.supportsUnifiedMediaControl || capabilities.supportsHangdogRemoteControl;
		this.snapshot = {
			powerState: this.snapshot.powerState,
			title: state.title || '',
			artist: state.artist || '',
			album: state.album || '',
			app: state.activeApp?.displayName ?? '',
			appBundleId: state.activeApp?.bundleIdentifier ?? '',
			duration: finiteNonNegative(state.duration),
			position: finiteNonNegative(state.elapsedTime),
			isPlaying: state.isPlaying,
			playbackState: normalizePlaybackState(state.playbackState),
			volumeAvailable: state.volumeAvailable,
			volume: normalizeVolume(state.volume),
			muted: state.isMuted,
			capabilities: {
				remote: remoteAvailable,
				playback: remoteAvailable,
				power: device.power !== undefined,
				nowPlaying: device.airplay.isConnected,
				volume: state.volumeAvailable,
				apps: device.apps !== undefined && (device.companionLink?.isConnected ?? false),
			},
		};
		this.callbacks.onSnapshot({ ...this.snapshot, capabilities: { ...this.snapshot.capabilities } });
		this.refreshArtwork(false);
	}

	/** Returns the currently usable Companion Link app controller. */
	private connectedApps(): NonNullable<AppleTV['apps']> {
		const device = this.device;
		if (device === undefined || !device.airplay.isConnected || !(device.companionLink?.isConnected ?? false)) {
			throw new AppleTvBackendError('not_connected');
		}
		if (device.apps === undefined) {
			throw new AppleTvBackendError('unsupported');
		}
		return device.apps;
	}

	/** Publishes independent AirPlay and Companion health. */
	private publishConnection(): void {
		const airplay = this.device?.airplay.isConnected ?? false;
		const companion = this.device?.companionLink?.isConnected ?? false;
		this.callbacks.onConnection({
			state:
				airplay && (this.target.companionLink === undefined || companion)
					? 'online'
					: airplay
						? 'degraded'
						: 'unavailable',
			online: airplay,
			airplay,
			companion,
		});
	}

	/** Disconnects and releases one SDK instance. */
	private async disposeDevice(): Promise<void> {
		const device = this.device;
		this.device = undefined;
		if (device === undefined) {
			return;
		}
		device.removeAllListeners();
		device.state.removeAllListeners();
		device.disconnect();
		await device.companionLink?.disconnectSafely();
		this.snapshot = emptyAppleTvSnapshot();
		this.artworkGeneration += 1;
		this.artworkTrackKey = undefined;
		this.publishedCover = undefined;
	}
}

/** Narrow project-owned power-controller boundary used for dispatch tests. */
export interface AppleTvPowerControllerPort {
	/** Sends the SDK wake command. */
	on(): Promise<void>;
	/** Sends the SDK suspend command. */
	off(): Promise<void>;
}

/**
 * Maps one public explicit power command to the SDK controller operation.
 *
 * @param controller - Connected power controller.
 * @param command - Validated public power command.
 */
export async function executePowerCommand(
	controller: AppleTvPowerControllerPort,
	command: AppleTvPowerCommand,
): Promise<void> {
	if (command === 'powerOn') {
		await controller.on();
		return;
	}
	await controller.off();
}

/**
 * Validates, de-duplicates, bounds, and deterministically sorts an upstream app catalog.
 *
 * @param values - Untrusted SDK app records.
 */
export function normalizeLaunchableApps(values: readonly unknown[]): AppleTvApp[] {
	if (values.length > 500) {
		throw new AppleTvBackendError('protocol_error');
	}
	const apps = new Map<string, AppleTvApp>();
	for (const value of values) {
		if (typeof value !== 'object' || value === null) {
			throw new AppleTvBackendError('protocol_error');
		}
		const bundleId = (value as Record<string, unknown>).bundleId;
		const name = (value as Record<string, unknown>).name;
		if (
			typeof bundleId !== 'string' ||
			!isBundleId(bundleId) ||
			typeof name !== 'string' ||
			name.trim().length === 0 ||
			name.length > 256
		) {
			throw new AppleTvBackendError('protocol_error');
		}
		apps.set(bundleId, { bundleId, name: name.trim() });
	}
	return [...apps.values()].sort(
		(left, right) => left.name.localeCompare(right.name) || left.bundleId.localeCompare(right.bundleId),
	);
}

/**
 * Accepts the conservative bundle-ID grammar supported by Apple launch requests.
 *
 * @param value - Candidate bundle identifier.
 */
export function isBundleId(value: string): boolean {
	return value.length <= 255 && /[.-]/.test(value) && /^[A-Za-z0-9.-]+$/.test(value);
}

/**
 * Validates and normalizes one URL command without dereferencing or retaining it.
 *
 * HTTP(S) universal links and application-specific schemes are accepted. Local
 * file, executable-data, and credential-bearing URLs are rejected.
 *
 * @param value - Untrusted state value.
 */
export function normalizeOpenUrl(value: string): string {
	const candidate = value.trim();
	if (candidate.length === 0 || candidate.length > 2048) {
		throw new AppleTvBackendError('unsupported');
	}
	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		throw new AppleTvBackendError('unsupported');
	}
	if (
		!/[A-Za-z]/.test(parsed.protocol[0] ?? '') ||
		parsed.username !== '' ||
		parsed.password !== '' ||
		['about:', 'blob:', 'data:', 'file:', 'javascript:'].includes(parsed.protocol.toLowerCase())
	) {
		throw new AppleTvBackendError('unsupported');
	}
	return candidate;
}

/**
 * Maps the protocol `PlaybackState.Enum` value to the public vocabulary.
 *
 * Values follow the MediaRemote protobuf: 1 Playing, 2 Paused, 3 Stopped,
 * 4 Interrupted, 5 Seeking; everything else, including 0 Unknown, is `unknown`.
 *
 * @param value - Raw enum value, or `undefined` before the first update.
 */
export function normalizePlaybackState(value: number | undefined): AppleTvPlaybackState {
	switch (value) {
		case 1:
			return 'playing';
		case 2:
			return 'paused';
		case 3:
			return 'stopped';
		case 4:
			return 'interrupted';
		case 5:
			return 'seeking';
		default:
			return 'unknown';
	}
}

/**
 * Converts one untrusted SDK artwork result into a bounded image source.
 *
 * A direct HTTP(S) URL is preferred because it keeps the state small; the adapter
 * never dereferences it. Embedded bytes become a `data:` URL only for known image
 * types up to {@link MAX_ARTWORK_BYTES}.
 *
 * @param result - SDK artwork result, or `null` when the item has none.
 */
export function normalizeArtwork(result: ArtworkSource | null | undefined): AppleTvArtwork | null {
	if (result === null || result === undefined) {
		return null;
	}
	if (typeof result.url === 'string' && isHttpUrl(result.url)) {
		return { cover: result.url };
	}
	const data = result.data;
	const mimeType = typeof result.mimeType === 'string' ? result.mimeType.toLowerCase() : '';
	if (
		data instanceof Uint8Array &&
		data.length > 0 &&
		data.length <= MAX_ARTWORK_BYTES &&
		ARTWORK_MIME_TYPES.has(mimeType)
	) {
		return { cover: `data:${mimeType};base64,${Buffer.from(data).toString('base64')}` };
	}
	return null;
}

/**
 * Accepts bounded credential-free HTTP(S) URLs only.
 *
 * @param value - Candidate URL.
 */
function isHttpUrl(value: string): boolean {
	if (value.length === 0 || value.length > 2048) {
		return false;
	}
	try {
		const parsed = new URL(value);
		return (
			(parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
			parsed.username === '' &&
			parsed.password === ''
		);
	} catch {
		return false;
	}
}

/**
 * Maps an unknown upstream failure to the stable public vocabulary.
 *
 * @param error - Unknown upstream failure.
 */
export function normalizeBackendError(error: unknown): AppleTvBackendError {
	if (error instanceof AppleTvBackendError) {
		return error;
	}
	if (error instanceof Error && /timeout/i.test(`${error.name} ${error.message}`)) {
		return new AppleTvBackendError('timeout');
	}
	return new AppleTvBackendError('protocol_error');
}

/**
 * Clamps unknown SDK timing values to a safe non-negative scalar.
 *
 * @param value - Unknown SDK timing scalar.
 */
function finiteNonNegative(value: number): number {
	return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Converts SDK volume into the public 0..100 percentage range.
 *
 * @param value - Unknown SDK volume scalar.
 */
function normalizeVolume(value: number): number {
	if (!Number.isFinite(value)) {
		return 0;
	}
	const percent = Math.abs(value) <= 1 ? value * 100 : value;
	return Math.min(100, Math.max(0, percent));
}
