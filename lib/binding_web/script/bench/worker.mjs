import { parentPort, workerData } from 'node:worker_threads';
import { firstUse } from './trial.mjs';

parentPort.postMessage(await firstUse(workerData));
