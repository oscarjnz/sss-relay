/**
 * PM2 process config para el relay de S.S.S.
 *
 * Convive con productivity-os (Next.js) en la misma VPS de 1GB de RAM:
 *   - productivity-os: hasta 450MB
 *   - relay:           hasta  150MB
 *   - sistema + nginx: ~200MB
 *   - margen libre:    ~200MB
 *
 * Deploy esperado:
 *   /var/www/relay/dist/index.js   (compilado de TS)
 *   /var/www/relay/.env            (con SUPABASE_*, RELAY_INTERNAL_SECRET)
 */
module.exports = {
  apps: [
    {
      name: "shs-relay",
      script: "dist/index.js",
      cwd: "/var/www/relay",
      instances: 1,
      exec_mode: "fork",
      max_memory_restart: "150M",
      // --env-file carga /var/www/relay/.env automáticamente (Node >= 20.6).
      // Sin esto, process.env.SUPABASE_URL queda undefined cuando PM2 arranca el proceso.
      node_args: "--env-file=/var/www/relay/.env --max-old-space-size=128",
      env: {
        NODE_ENV: "production",
        PORT: 8080,
      },
      error_file: "/var/log/shs-relay/error.log",
      out_file: "/var/log/shs-relay/out.log",
      merge_logs: true,
      time: true,
    },
  ],
};
