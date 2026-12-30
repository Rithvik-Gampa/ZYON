import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { SAMPLE_CLASSROOM_BEFORE_URL, SAMPLE_CLASSROOM_AFTER_URL } from '../src/types.ts';
import { analyzeImage } from '../src/services/api.ts';
import { captureCompressedFrame, buildLiveSceneContextText } from '../src/services/liveCameraEngine.ts';
import { VisionAnalyzeRequestSchema } from '../server/models/schemas.ts';
import { compareImageWithObservation } from '../server/services/visionService.ts';

test('comparison asks for independent visual evidence and distinguishes a gap from contact', async t => {
  const priorKey = process.env.AICREDITS_API_KEY;
  process.env.AICREDITS_API_KEY = 'test-only';
  t.after(() => {
    if (priorKey === undefined) delete process.env.AICREDITS_API_KEY;
    else process.env.AICREDITS_API_KEY = priorKey;
  });
  let prompt;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    prompt = JSON.parse(init.body).messages.find(m => m.role === 'user').content[0].text;
    return Response.json({ choices: [{ message: { content: '{"changeStatus":"uncertain"}' } }] });
  });
  const result = await compareImageWithObservation({
    previousObservation: 'Backpack against the desk.',
    currentImageBase64: 'data:image/jpeg;base64,' + (await classroom(SAMPLE_CLASSROOM_AFTER_URL)).toString('base64'),
  });
  assert.match(prompt, /currentObservation.*visible gap[\s\S]*Backpack against the desk/);
  assert.equal(result.changeStatus, 'uncertain');
});

const classroom = (url) => readFile(new URL('..' + url, import.meta.url));

test('classroom demo has distinct JPEGs and sends the original bytes for OCR', async t => {
  const before = await classroom(SAMPLE_CLASSROOM_BEFORE_URL);
  const after = await classroom(SAMPLE_CLASSROOM_AFTER_URL);
  for (const image of [before, after]) {
    assert.equal(image.readUInt16BE(), 0xffd8);
    assert.equal(image.readUInt16BE(image.length - 2), 0xffd9);
  }
  assert.ok(!before.equals(after));

  const imageBase64 = 'data:image/jpeg;base64,' + before.toString('base64');
  const focusPrompt = 'Read visible signs and labels verbatim.';
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/vision/analyze');
    assert.equal(options.method, 'POST');
    const input = VisionAnalyzeRequestSchema.parse(JSON.parse(options.body));
    assert.equal(input.focusPrompt, focusPrompt);
    assert.equal(input.saveToConversation, false);
    assert.ok(input.imageBase64 === imageBase64);
    return Response.json({});
  });
  await analyzeImage({ imageBase64, mimeType: 'image/jpeg', focusPrompt, saveToConversation: false });
  assert.equal(request.mock.callCount(), 1);
});

test('camera ignores unready frames, scales 1080p proportionally and does not enlarge smaller frames', () => {
  const draws = [];
  const canvas = {
    getContext: () => ({ drawImage: (...args) => draws.push(args) }),
    toDataURL: type => 'data:' + type + ';base64,dGVzdA==',
  };
  const video = { videoWidth: 0, videoHeight: 0 };
  assert.equal(captureCompressedFrame(video, canvas), null);
  assert.equal(draws.length, 0);
  for (const [w, h, width, height] of [[1920, 1080, 768, 432], [360, 640, 360, 640]]) {
    Object.assign(video, { videoWidth: w, videoHeight: h });
    const frame = captureCompressedFrame(video, canvas);
    assert.equal(frame.mimeType, 'image/jpeg');
    assert.match(frame.imageBase64, /^data:image\/jpeg;base64,/);
    assert.deepEqual(draws.at(-1), [video, 0, 0, width, height]);
    assert.deepEqual([canvas.width, canvas.height], [width, height]);
  }
});

test('scene context identifies historical evidence separately from the latest sampled frame', () => {
  const scene = { lastFrame: null, recentSummaries: [] };
  assert.equal(buildLiveSceneContextText(scene), '');
  scene.recentSummaries = ['Bag near desk.', 'Bag near window.'].map((summary, index) => ({
    at: new Date(index * 1000).toISOString(), summary, personPresent: false,
  }));
  scene.lastFrame = {
    summary: 'Bag near window.', personPresent: false,
    objects: [{ label: 'Bag', position: 'by window' }], visibleText: ['Room 204'],
    hasMeaningfulChange: false, changeAnnouncement: 'Unverified change',
  };
  const context = buildLiveSceneContextText(scene);
  assert.match(context, /Earlier live frame .*Bag near desk/);
  assert.match(context, /Latest sampled live frame: Bag near window/);
  assert.match(context, /Visible text: Room 204/);
  assert.doesNotMatch(context, /Unverified change/);
});
