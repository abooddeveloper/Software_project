import Joi from 'joi';

const environmentSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().port().default(3000),
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required(),
  JWT_ACCESS_SECRET: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32).default('local-development-secret-change-before-deploy'),
  }),
  JWT_ACCESS_TTL: Joi.string().default('15m'),
  ELECTROCO_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:4001'),
  ELECTROCO_SIGNING_SECRET: Joi.string().min(16).default('dev-electroco-signing-secret'),
  AQUACO_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:4002'),
  TOPUPNET_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:4003'),
  TOPUPNET_CALLBACK_SECRET: Joi.string().min(16).default('dev-topupnet-callback-secret'),
  BILLER_TIMEOUT_MS: Joi.number().integer().min(1).optional(),
}).unknown(true);

export function validateEnvironment(environment: Record<string, unknown>): Record<string, unknown> {
  const { error, value } = environmentSchema.validate(environment, {
    abortEarly: false,
    convert: true,
  });

  if (error) {
    throw new Error(`Invalid environment configuration: ${error.message}`);
  }

  return value as Record<string, unknown>;
}
