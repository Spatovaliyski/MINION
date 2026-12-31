// Runtime config, filled per environment at build/deploy time. Shipped to the
// browser: nothing secret belongs in it. App code never reads process.env.
export default window.config;
