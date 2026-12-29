const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const path = require('path');
const os = require('os');

class Logger {
  constructor() {
    this.logDir = path.join(os.homedir(), '.OpenCluely', 'logs');
    this.setupLogger();
  }

  setupLogger() {
    const logFormat = winston.format.combine(
      winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
      // Only structured diagnostic counters may accompany a service event.
      winston.format.printf(info => {
        const { timestamp, level, service } = info;
        const event = info.exception ? 'Uncaught exception' : info.rejection ? 'Unhandled rejection'
          : typeof info.message === 'string' ? info.message : 'Application error';
        const fields = {};
        for (const name of ['pid', 'duration', 'attempt', 'statusCode', 'textLength', 'responseLength', 'loggedIn']) {
          if (Number.isFinite(info[name]) || typeof info[name] === 'boolean') fields[name] = info[name];
        }
        return `${timestamp} ${level.toUpperCase()} [${service || 'APP'}] ${event} ${JSON.stringify(fields)}`;
      })
    );

    this.logger = winston.createLogger({
      level: process.env.LOG_LEVEL || 'info',
      // Electron 29 can report this macOS permission denial as an unhandled
      // rejection before getSources() reaches our catch. Log it, but let the
      // capture handler stop listening and show the permission instructions.
      exitOnError: error => process.platform !== 'darwin'
        || (error?.message ?? error) !== 'Failed to get sources.',
      format: logFormat,
      defaultMeta: { pid: process.pid },
      transports: [
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.colorize(),
            logFormat
          ),
          stderrLevels: ['error', 'warn']
        }),
        new DailyRotateFile({
          filename: path.join(this.logDir, 'application-%DATE%.log'),
          datePattern: 'YYYY-MM-DD',
          maxSize: '20m',
          maxFiles: '14d',
          level: 'info'
        }),
        new DailyRotateFile({
          filename: path.join(this.logDir, 'error-%DATE%.log'),
          datePattern: 'YYYY-MM-DD',
          maxSize: '20m',
          maxFiles: '30d',
          level: 'error'
        })
      ],
      exceptionHandlers: [
        new winston.transports.File({
          filename: path.join(this.logDir, 'exceptions.log'), maxsize: 5242880, maxFiles: 3
        })
      ],
      rejectionHandlers: [
        new winston.transports.File({
          filename: path.join(this.logDir, 'rejections.log'), maxsize: 5242880, maxFiles: 3
        })
      ]
    });
  }

  createServiceLogger(serviceName) {
    return {
      debug: (message, meta = {}) => this.logger.debug(message, { service: serviceName, ...meta }),
      info: (message, meta = {}) => this.logger.info(message, { service: serviceName, ...meta }),
      warn: (message, meta = {}) => this.logger.warn(message, { service: serviceName, ...meta }),
      error: (message, meta = {}) => this.logger.error(message, { service: serviceName, ...meta }),
      logPerformance: (operation, startTime, metadata = {}) => this.logPerformance(operation, startTime, { service: serviceName, ...metadata })
    };
  }

  getSystemMetrics() {
    return {
      memory: process.memoryUsage(),
      uptime: process.uptime(),
      platform: process.platform,
      nodeVersion: process.version
    };
  }

  logPerformance(operation, startTime, metadata = {}) {
    const duration = Date.now() - startTime;
    this.logger.info(`Performance: ${operation} completed`, {
      service: 'PERFORMANCE',
      duration,
      ...metadata
    });
    return duration;
  }
}

module.exports = new Logger();
