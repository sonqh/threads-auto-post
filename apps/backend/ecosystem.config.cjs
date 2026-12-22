module.exports = {
  apps: [
    {
      name: "api-server",
      script: "./dist/index.js",
      instances: 1,
      exec_mode: "fork",
      // A dependency can be away for a while. Wait longer after each failed start.
      exp_backoff_restart_delay: 1000,
      env: {
        NODE_ENV: "production",
        PORT: 3001,
      },
      error_file: "./logs/api-error.log",
      out_file: "./logs/api-out.log",
      merge_logs: true,
    },
    {
      name: "worker",
      script: "./dist/worker.js",
      instances: 1,
      exec_mode: "fork",
      // A dependency can be away for a while. Wait longer after each failed start.
      exp_backoff_restart_delay: 1000,
      env: {
        NODE_ENV: "production",
      },
      error_file: "./logs/worker-error.log",
      out_file: "./logs/worker-out.log",
      merge_logs: true,
      // An active send gets time to finish and to save its result.
      kill_timeout: 50_000,
    },
  ],
};
