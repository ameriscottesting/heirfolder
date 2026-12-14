// The serverless build's entry point (bundled by scripts/build-local.ts). The order matters:
// local-setup switches the API to run in the page before main starts the app.
import './local-setup.js';
import './main.js';
