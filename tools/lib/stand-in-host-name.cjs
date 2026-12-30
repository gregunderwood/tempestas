// Preloaded into the showcase server, so one simulated node carries the server's own name and is listed as the controller.
const os = require('node:os');

const standInHostName = process.env.STAND_IN_HOST_NAME;
if (!standInHostName) throw new Error('STAND_IN_HOST_NAME is not set');

os.hostname = () => standInHostName;
