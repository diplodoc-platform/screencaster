// The local agent starts this stdio relay. The application owns the only dispatcher.
import {connect} from 'node:net';

import {relayEndpoint} from './relay-endpoint.js';

const {address} = relayEndpoint(process.argv[2]);
// Drop inherited agent authentication before connecting to the local dispatcher.
for (const name of Object.keys(process.env)) delete process.env[name];
const socket = connect({path: address});
socket.on('error', () => {
    process.exitCode = 1;
});
process.stdout.on('error', () => socket.destroy());
process.stdin.on('error', () => socket.destroy());
socket.once('close', () => process.stdin.destroy());
process.stdin.pipe(socket).pipe(process.stdout);
