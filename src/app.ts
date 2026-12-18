import express from 'express';

const app = express();

app.use(express.json());

app.get('/', (req, res) => {
  res.json({
    message: 'Application is running',
  });
});

app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
  });
});
app.get('/api', (req, res) => {
  res.json({ message: 'API is working' });
});

export default app;
