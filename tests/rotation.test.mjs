import test from 'node:test';
import assert from 'node:assert/strict';
import { quarterTurn, rotationFit, rotationFilter } from '../src/media.mjs';

test('rotation snaps to quarter turns between 0 and 270', () => {
  assert.equal(quarterTurn(undefined), 0);
  assert.equal(quarterTurn(90), 90);
  assert.equal(quarterTurn(360), 0);
  assert.equal(quarterTurn(450), 90);
  assert.equal(quarterTurn(-90), 270);
  assert.equal(quarterTurn(89), 90);
});

test('a sideways picture is scaled to fit its box', () => {
  // 16:9 video in a 16:9 box turned 90°: the 9-wide picture becomes 1600 tall, scaled to fit 900.
  assert.equal(rotationFit(90, { width: 1600, height: 900 }, { width: 1920, height: 1080 }), (900 / 1920) / (1600 / 1920));
  // A portrait phone video in a landscape box turned on its side fills the width.
  const fit = rotationFit(270, { width: 1600, height: 900 }, { width: 1080, height: 1920 });
  assert.ok(Math.abs(fit - (1600 / 1920) / (900 / 1920)) < 1e-9);
  assert.equal(rotationFit(180, { width: 1600, height: 900 }, { width: 1920, height: 1080 }), 1);
  assert.equal(rotationFit(90, { width: 0, height: 0 }, { width: 1920, height: 1080 }), 1);
});

test('ffmpeg filters turn the picture clockwise', () => {
  assert.equal(rotationFilter(0), '');
  assert.equal(rotationFilter(90), 'transpose=1');
  assert.equal(rotationFilter(180), 'hflip,vflip');
  assert.equal(rotationFilter(270), 'transpose=2');
});
