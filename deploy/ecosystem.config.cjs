module.exports = {
  apps: [{
    name: 'taskdesk-api',
    cwd: '/data/app/taskdesk',
    script: '/data/app/taskdesk/current/server/main.mjs',
    node_args: '--env-file=/data/app/taskdesk/.env',
    instances: 1,
    exec_mode: 'fork',
    autorestart: true,
    max_memory_restart: '220M',
    env: { NODE_ENV: 'production' },
  }],
};
