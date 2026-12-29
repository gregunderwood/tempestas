// Preloaded into a server by tools/server-stop-check.sh: logs when each wait of its shutdown starts and ends, so a server that never exits names what holds it.
const { appendFileSync } = require('node:fs');
const http = require('node:http');
const { createRequire } = require('node:module');

const requireFromServer = createRequire(process.argv[1]);
const { MqttClient } = requireFromServer('mqtt');
const { Pool } = requireFromServer('pg');

function logWait(moment, name) {
  appendFileSync(
    process.env.SHUTDOWN_WAITS_LOG,
    `${moment} ${Date.now()} ${name}\n`,
  );
}

function logPromisedWait(name, promise) {
  logWait('start', name);
  promise.then(
    () => logWait('end', name),
    () => logWait('end', name),
  );
  return promise;
}

function isOfflineStatus(topic, payload) {
  return topic.endsWith('/server/status') && payload.includes('"offline"');
}

const { publishAsync, endAsync } = MqttClient.prototype;
MqttClient.prototype.publishAsync = function (topic, payload, ...rest) {
  const publishing = publishAsync.call(this, topic, payload, ...rest);
  return isOfflineStatus(topic, payload)
    ? logPromisedWait('offline status', publishing)
    : publishing;
};
MqttClient.prototype.endAsync = function (...endArguments) {
  return logPromisedWait(
    'broker disconnect',
    endAsync.apply(this, endArguments),
  );
};

const { close } = http.Server.prototype;
http.Server.prototype.close = function (...closeArguments) {
  if (this.listening) {
    logWait('start', 'web requests');
    this.once('close', () => logWait('end', 'web requests'));
  }
  return close.apply(this, closeArguments);
};

const { end } = Pool.prototype;
Pool.prototype.end = function (onEnded) {
  logWait('start', 'database pool');
  return end.call(this, (error) => {
    logWait('end', 'database pool');
    onEnded?.(error);
  });
};
