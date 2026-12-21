// PM2 process file: keeps the CareDayDesk server running and restarts it after a crash or a reboot.
//   pm2 start deploy/ecosystem.config.cjs     (from the project folder)
//   pm2 save && pm2 startup                   (start again after the server reboots)
// All settings are read from server/.env.
module.exports = {
  apps: [
    {
      name: 'caredaydesk',
      cwd: __dirname + '/../server',
      script: 'src/index.js',
      instances: 1, // one process only: the message scheduler must not run twice
      exec_mode: 'fork',
      max_memory_restart: '500M',
      kill_timeout: 10000,
      time: true,
    },
  ],
};
