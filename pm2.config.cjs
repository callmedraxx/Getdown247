module.exports = {
  apps: [
    {
      name: "wager47bot",
      script: "dist/server.js",
      instances: "max",
      exec_mode: "cluster",
      watch: false,
      env: {
        NODE_ENV: "production"
      }
    }
  ]
};

