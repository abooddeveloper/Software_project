import { Test } from '@nestjs/testing';
import request from 'supertest';
import { HealthModule } from './health.module.js';

describe('HealthController', () => {
  it('serves the versioned health endpoint', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [HealthModule] }).compile();
    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    try {
      const response = await request(app.getHttpServer()).get('/api/v1/health');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'OK' });
    } finally {
      await app.close();
    }
  });
});
