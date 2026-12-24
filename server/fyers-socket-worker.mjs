import { parentPort, workerData } from 'node:worker_threads';
import sdk from 'fyers-api-v3';

// Isolate the SDK so closing the final browser subscriber also releases its socket and timers.
try {
  const socket = new sdk.fyersDataSocket(workerData.authorization, undefined, false);
  socket.on('message', (data) => {
    if (data?.s === 'error' || data?.s === 'err') {
      parentPort.postMessage({ event: 'error', code: data.code, rejected: true });
    } else if (data?.type === 'sub' && data.s === 'ok') {
      parentPort.postMessage({ event: 'ready' });
    } else if (['if', 'sf'].includes(data?.type) && workerData.symbols.includes(data.symbol)) {
      parentPort.postMessage({ event: 'quote', data: {
        symbol: data.symbol, ltp: data.ltp, ch: data.ch, chp: data.chp, exch_feed_time: data.exch_feed_time ?? data.last_traded_time,
      } });
    }
  });
  socket.on('connect', () => {
    try { socket.subscribe(workerData.symbols); }
    catch { parentPort.postMessage({ event: 'error', rejected: true }); }
  });
  socket.on('error', (error) => parentPort.postMessage({ event: 'error', code: error?.code }));
  socket.on('close', () => parentPort.postMessage({ event: 'error' }));
  socket.connect();
} catch {
  parentPort.postMessage({ event: 'error', rejected: true });
}
