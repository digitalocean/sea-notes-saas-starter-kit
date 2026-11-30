import { InvoiceService, InvoiceData } from './invoiceService';

// Mock the OpenAI SDK, which the service uses to talk to DigitalOcean's Serverless Inference API
const mockCreate = jest.fn();
const mockModelsList = jest.fn();
const mockOpenAIConstructor = jest.fn();

jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((options: unknown) => {
    mockOpenAIConstructor(options);
    return {
      chat: { completions: { create: mockCreate } },
      models: { list: mockModelsList },
    };
  }),
}));

// Mock serverConfig. jest.mock factories are hoisted, so the config object is created inside
// the factory and accessed through the mocked module.
jest.mock('../../settings', () => ({
  serverConfig: {
    GradientAI: {
      doInferenceApiKey: 'test-api-key' as string | undefined,
    },
    Resend: {
      fromEmail: 'support@example.com',
    },
  },
}));

import { serverConfig } from '../../settings';

const mockGradientAIConfig = serverConfig.GradientAI as { doInferenceApiKey?: string };

const SERVICE_NAME = 'Invoice Service (DigitalOcean GradientAI Serverless Inference)';

describe('InvoiceService', () => {
  let invoiceService: InvoiceService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    mockGradientAIConfig.doInferenceApiKey = 'test-api-key';
    invoiceService = new InvoiceService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('constructor', () => {
    it('creates an OpenAI client pointed at the DigitalOcean inference endpoint', () => {
      expect(mockOpenAIConstructor).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKey: 'test-api-key',
          baseURL: 'https://inference.do-ai.run/v1',
        })
      );
    });
  });

  describe('checkConfiguration', () => {
    it('should return configured and connected when the API key is set and reachable', async () => {
      mockModelsList.mockResolvedValue({ data: [] });

      const config = await invoiceService.checkConfiguration();

      expect(config.configured).toBe(true);
      expect(config.connected).toBe(true);
      expect(config.name).toBe(SERVICE_NAME);
    });

    it('should return connected false when the API cannot be reached', async () => {
      mockModelsList.mockRejectedValue(new Error('Unauthorized'));

      const config = await invoiceService.checkConfiguration();

      expect(config.configured).toBe(true);
      expect(config.connected).toBe(false);
      expect(config.error).toBe('Unauthorized');
    });

    it('should return configured false when config is missing', async () => {
      mockGradientAIConfig.doInferenceApiKey = undefined;

      const newService = new InvoiceService();
      const config = await newService.checkConfiguration();

      expect(config.configured).toBe(false);
      expect(config.connected).toBe(false);
      expect(config.configToReview).toContain('doInferenceApiKey');
    });
  });

  describe('generateInvoice', () => {
    const mockInvoiceData: InvoiceData = {
      customerName: 'John Doe',
      customerEmail: 'john@example.com',
      planName: 'Pro Plan',
      planDescription: 'Advanced features for power users',
      amount: 12.0,
      interval: 'month',
      features: ['Unlimited notes', 'Real-time sync'],
      subscriptionId: 'sub_123',
      invoiceDate: new Date('2024-01-01'),
      invoiceNumber: 'INV-20240101-0001',
    };

    const completionWith = (content: string | null) => ({
      choices: [{ message: { content } }],
    });

    it('should generate invoice with AI when service is configured', async () => {
      mockCreate.mockResolvedValue(
        completionWith(
          JSON.stringify({
            html: '<html>Test Invoice</html>',
            text: 'Test Invoice Text',
            subject: 'Test Invoice Subject',
          })
        )
      );

      const result = await invoiceService.generateInvoice(mockInvoiceData);

      expect(result.html).toBe('<html>Test Invoice</html>');
      expect(result.text).toBe('Test Invoice Text');
      expect(result.subject).toBe('Test Invoice Subject');
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'llama3-8b-instruct',
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: 'system',
              content: expect.stringContaining('professional invoice generator'),
            }),
            expect.objectContaining({
              role: 'user',
              content: expect.stringContaining('John Doe'),
            }),
          ]),
        })
      );
    });

    it('should extract JSON embedded in surrounding text', async () => {
      mockCreate.mockResolvedValue(
        completionWith(
          'Here is your invoice:\n' +
            JSON.stringify({ html: '<p>Hi</p>', text: 'Hi', subject: 'Your invoice' }) +
            '\nThanks!'
        )
      );

      const result = await invoiceService.generateInvoice(mockInvoiceData);

      expect(result).toEqual({ html: '<p>Hi</p>', text: 'Hi', subject: 'Your invoice' });
    });

    it('should fill missing AI fields from the fallback template', async () => {
      mockCreate.mockResolvedValue(completionWith(JSON.stringify({ html: '<p>Only html</p>' })));

      const result = await invoiceService.generateInvoice(mockInvoiceData);

      expect(result.html).toBe('<p>Only html</p>');
      expect(result.text).toContain('INVOICE - INV-20240101-0001');
      expect(result.subject).toContain('INV-20240101-0001');
    });

    it('should fallback to template when AI response is invalid', async () => {
      mockCreate.mockResolvedValue(completionWith('Invalid response without JSON'));

      const result = await invoiceService.generateInvoice(mockInvoiceData);

      expect(result.html).toContain('SeaNotes');
      expect(result.html).toContain('John Doe');
      expect(result.html).toContain('Pro Plan');
      expect(result.text).toContain('INVOICE - INV-20240101-0001');
      expect(result.subject).toContain('INV-20240101-0001');
      expect(result.html).toContain('mailto:support@example.com');
    });

    it('should fallback to template when AI returns no choices', async () => {
      mockCreate.mockResolvedValue({ choices: [] });

      const result = await invoiceService.generateInvoice(mockInvoiceData);

      expect(result.html).toContain('John Doe');
      expect(result.subject).toContain('INV-20240101-0001');
    });

    it('should fallback to template when AI service fails', async () => {
      mockCreate.mockRejectedValue(new Error('Network error'));

      const result = await invoiceService.generateInvoice(mockInvoiceData);

      expect(result.html).toContain('SeaNotes');
      expect(result.html).toContain('John Doe');
      expect(result.html).toContain('Pro Plan');
      expect(result.text).toContain('INVOICE - INV-20240101-0001');
      expect(result.subject).toContain('INV-20240101-0001');
    });

    it('should throw error when service is not configured', async () => {
      mockGradientAIConfig.doInferenceApiKey = undefined;

      const newService = new InvoiceService();

      await expect(newService.generateInvoice(mockInvoiceData)).rejects.toThrow(
        'Invoice service not configured'
      );
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });

  describe('isRequired', () => {
    it('should return false as invoice service is optional', () => {
      expect(invoiceService.isRequired()).toBe(false);
    });
  });
});
