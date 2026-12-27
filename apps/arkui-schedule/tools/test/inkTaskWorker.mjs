import { parentPort, threadId, workerData } from 'node:worker_threads';
import { registerHooks } from 'node:module';
import * as fs from 'node:fs';
import * as sha from '../.build/model/sha256.js';

registerHooks({
  resolve(specifier, context, next)
  {
    const local = specifier.startsWith('.') && !specifier.endsWith('.js');

    return next(local ? specifier + '.js' : specifier, context);
  }
});

const draft = await import('../.build/model/draft.js');
const objects = await import('../.build/model/pageObjects.js');
const store = {};
const ink = {};
const fileIo = {
  ...fs, accessSync: fs.existsSync, listFileSync: fs.readdirSync,
  mkdirSync: (path, recursive) => fs.mkdirSync(path, { recursive }),
  openSync: path => ({ fd: fs.openSync(path, 'w') }),
  closeSync: file => fs.closeSync(file.fd),
  readTextSync: path => fs.readFileSync(path, 'utf8'), OpenMode: {}
};

class Encoder
{
  encodeInto(text)
  {

    return new TextEncoder().encode(text);
  }
}

const imports = new Map([
  ['@kit.CoreFileKit', { fileIo }],
  ['@kit.ArkTS', { util: { TextEncoder: Encoder }, collections: { Array } }],
  ['../model/draft', draft], ['../model/sha256', sha], ['../model/pageObjects', objects],
  ['../services/draftStore', store], ['./scheduleStore', {
    scheduleStore: { getFilesDir: () => workerData.root, isReady: () => true }, describeError: () => '测试异常'
  }]
]);

Function('require', 'exports', workerData.store)(name => imports.get(name), store);
Function('require', 'exports', workerData.ink +
  '\nObject.assign(exports, { encodeInk, stageInk, publishInk });')(name => imports.get(name), ink);

parentPort.on('message', ({ phase, batch }) =>
{
  try
  {
    parentPort.postMessage({ threadId, result: ink[phase](batch) });
  }
  catch (error)
  {
    parentPort.postMessage({ threadId, error: error.message });
  }
});
