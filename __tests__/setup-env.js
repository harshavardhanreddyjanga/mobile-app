// Runs before each test file.
// The API address the app reads at startup.
process.env.EXPO_PUBLIC_API_URL = 'https://api.test';
// Load routes synchronously when rendering ExpoRoot in tests (as renderRouter does).
process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
