/// <reference types="mocha" />

import { expect } from 'chai';

import {
	AppleTvBackendError,
	executePowerCommand,
	isBundleId,
	MAX_ARTWORK_BYTES,
	normalizeArtwork,
	normalizeLaunchableApps,
	normalizeOpenUrl,
	normalizePlaybackState,
} from './appleTvBackend';

describe('AppleTvBackend playback state normalization', () => {
	it('maps protocol playback enum values to the public vocabulary', () => {
		expect([0, 1, 2, 3, 4, 5].map(normalizePlaybackState)).to.deep.equal([
			'unknown',
			'playing',
			'paused',
			'stopped',
			'interrupted',
			'seeking',
		]);
	});

	it('treats missing or unexpected values as unknown', () => {
		expect(normalizePlaybackState(undefined)).to.equal('unknown');
		expect(normalizePlaybackState(42)).to.equal('unknown');
		expect(normalizePlaybackState(-1)).to.equal('unknown');
	});
});

describe('AppleTvBackend artwork normalization', () => {
	const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);

	it('prefers a direct HTTP(S) URL and never inlines bytes alongside it', () => {
		expect(
			normalizeArtwork({
				url: 'https://is1-ssl.mzstatic.com/image/600x600.jpg',
				data: jpeg,
				mimeType: 'image/jpeg',
			}),
		).to.deep.equal({ cover: 'https://is1-ssl.mzstatic.com/image/600x600.jpg' });
	});

	it('builds a data URL from embedded bytes of an allowed image type', () => {
		expect(normalizeArtwork({ url: null, data: jpeg, mimeType: 'IMAGE/JPEG' })).to.deep.equal({
			cover: `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`,
		});
	});

	it('falls back to bytes when the URL is unsafe or not HTTP(S)', () => {
		for (const url of [
			'file:///etc/passwd',
			'javascript:alert(1)',
			'https://user:secret@example.com/a.jpg',
			'nonsense',
		]) {
			expect(normalizeArtwork({ url, data: jpeg, mimeType: 'image/png' })?.cover).to.match(
				/^data:image\/png;base64,/,
			);
		}
	});

	it('returns null for missing, empty, oversized, or non-image artwork', () => {
		expect(normalizeArtwork(null)).to.equal(null);
		expect(normalizeArtwork(undefined)).to.equal(null);
		expect(normalizeArtwork({ url: null, data: null, mimeType: 'image/jpeg' })).to.equal(null);
		expect(normalizeArtwork({ url: null, data: new Uint8Array(0), mimeType: 'image/jpeg' })).to.equal(null);
		expect(
			normalizeArtwork({ url: null, data: new Uint8Array(MAX_ARTWORK_BYTES + 1), mimeType: 'image/jpeg' }),
		).to.equal(null);
		expect(normalizeArtwork({ url: null, data: jpeg, mimeType: 'image/svg+xml' })).to.equal(null);
		expect(normalizeArtwork({ url: null, data: jpeg, mimeType: 'text/html' })).to.equal(null);
	});
});

describe('AppleTvBackend app normalization', () => {
	it('de-duplicates and sorts valid launchable apps without exposing SDK records', () => {
		expect(
			normalizeLaunchableApps([
				{ bundleId: 'com.example.Second', name: ' Second ' },
				{ bundleId: 'com.example.First', name: 'First' },
				{ bundleId: 'com.example.Second', name: 'Second' },
			]),
		).to.deep.equal([
			{ bundleId: 'com.example.First', name: 'First' },
			{ bundleId: 'com.example.Second', name: 'Second' },
		]);
	});

	it('rejects malformed, unbounded, or incomplete app records with a stable error', () => {
		for (const values of [
			[{ bundleId: 'invalid', name: 'Invalid' }],
			[{ bundleId: 'com.example.Valid', name: '' }],
		]) {
			expect(() => normalizeLaunchableApps(values)).to.throw(AppleTvBackendError, 'protocol_error');
		}
		expect(() => normalizeLaunchableApps(Array.from({ length: 501 }, () => ({})))).to.throw(
			AppleTvBackendError,
			'protocol_error',
		);
	});

	it('accepts conservative Apple-style bundle identifiers only', () => {
		expect(isBundleId('com.example.Player')).to.equal(true);
		expect(isBundleId('com.example-player.Player2')).to.equal(true);
		expect(isBundleId('com.example..Player')).to.equal(true);
		expect(isBundleId('invalid')).to.equal(false);
		expect(isBundleId('com.example player')).to.equal(false);
	});

	it('accepts bounded universal and app URLs while rejecting unsafe forms', () => {
		expect(normalizeOpenUrl(' https://example.test/live?channel=one ')).to.equal(
			'https://example.test/live?channel=one',
		);
		expect(normalizeOpenUrl('example-player://live/one')).to.equal('example-player://live/one');
		for (const url of [
			'',
			'not a URL',
			'https://user:secret@example.test/live',
			'file:///private/example',
			'javascript:alert(1)',
			`https://example.test/${'x'.repeat(2048)}`,
		]) {
			expect(() => normalizeOpenUrl(url)).to.throw(AppleTvBackendError, 'unsupported');
		}
	});

	it('maps explicit power commands to wake and suspend operations', async () => {
		const calls: string[] = [];
		const controller = {
			on: () => {
				calls.push('on');
				return Promise.resolve();
			},
			off: () => {
				calls.push('off');
				return Promise.resolve();
			},
		};

		await executePowerCommand(controller, 'powerOn');
		await executePowerCommand(controller, 'powerOff');

		expect(calls).to.deep.equal(['on', 'off']);
	});
});
