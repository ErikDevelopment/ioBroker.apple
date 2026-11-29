/// <reference types="mocha" />

import { expect } from 'chai';

import { deriveAppleTvActivity, emptyAppleTvSnapshot, type AppleTvSnapshot } from './appleTv';

/**
 * Builds the activity input from the empty snapshot.
 *
 * @param overrides - Fields to change.
 */
function input(
	overrides: Partial<Pick<AppleTvSnapshot, 'powerState' | 'playbackState' | 'isPlaying'>>,
): Pick<AppleTvSnapshot, 'powerState' | 'playbackState' | 'isPlaying'> {
	return { ...emptyAppleTvSnapshot(), ...overrides };
}

describe('Apple TV activity derivation', () => {
	it('starts as unknown before power or playback is reported', () => {
		expect(deriveAppleTvActivity(emptyAppleTvSnapshot())).to.equal('unknown');
	});

	it('reports off while asleep, even with a stale playback state', () => {
		expect(deriveAppleTvActivity(input({ powerState: 'asleep' }))).to.equal('off');
		expect(deriveAppleTvActivity(input({ powerState: 'asleep', playbackState: 'paused' }))).to.equal('off');
		expect(
			deriveAppleTvActivity(input({ powerState: 'asleep', playbackState: 'playing', isPlaying: true })),
		).to.equal('off');
	});

	it('reports playing for active or seeking playback', () => {
		expect(deriveAppleTvActivity(input({ powerState: 'awake', playbackState: 'playing' }))).to.equal('playing');
		expect(deriveAppleTvActivity(input({ powerState: 'awake', playbackState: 'seeking' }))).to.equal('playing');
		expect(deriveAppleTvActivity(input({ powerState: 'unknown', isPlaying: true }))).to.equal('playing');
	});

	it('reports paused for paused or interrupted playback', () => {
		expect(deriveAppleTvActivity(input({ powerState: 'awake', playbackState: 'paused' }))).to.equal('paused');
		expect(deriveAppleTvActivity(input({ powerState: 'screensaver', playbackState: 'interrupted' }))).to.equal(
			'paused',
		);
	});

	it('reports on for an awake device without active playback', () => {
		for (const powerState of ['awake', 'screensaver', 'idle']) {
			expect(deriveAppleTvActivity(input({ powerState }))).to.equal('on');
			expect(deriveAppleTvActivity(input({ powerState, playbackState: 'stopped' }))).to.equal('on');
		}
		expect(deriveAppleTvActivity(input({ powerState: 'unknown', playbackState: 'stopped' }))).to.equal('on');
	});
});
