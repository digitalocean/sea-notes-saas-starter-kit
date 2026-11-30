import { NextRequest } from 'next/server';
import { POST } from './route';
import { createInvoiceService } from 'services/invoice/invoiceFactory';
import { createDatabaseService } from 'services/database/databaseFactory';
import { createBillingService } from 'services/billing/billingFactory';
import { createStorageService } from 'services/storage/storageFactory';
import { pdfService } from 'services/pdf/pdfService';

// Mock the session lookup used by withAuth (next-auth itself ships ESM that Jest can't load)
const mockAuth = jest.fn();
jest.mock('lib/auth/auth', () => ({
  auth: () => mockAuth(),
}));

// Mock all services
jest.mock('services/invoice/invoiceFactory');
jest.mock('services/database/databaseFactory');
jest.mock('services/billing/billingFactory');
jest.mock('services/storage/storageFactory');
// Factory mock: puppeteer is ESM-only, so the real module must never be loaded by Jest
jest.mock('services/pdf/pdfService', () => ({
  pdfService: {
    isAvailable: jest.fn(),
    generateInvoicePDF: jest.fn(),
  },
}));

const mockCreateInvoiceService = createInvoiceService as jest.MockedFunction<typeof createInvoiceService>;
const mockCreateDatabaseService = createDatabaseService as jest.MockedFunction<typeof createDatabaseService>;
const mockCreateBillingService = createBillingService as jest.MockedFunction<typeof createBillingService>;
const mockCreateStorageService = createStorageService as jest.MockedFunction<typeof createStorageService>;

describe('generateInvoiceStorageHandler', () => {
  const mockUser = {
    id: 'user-123',
    role: 'USER',
    email: 'test@example.com'
  };

  const mockRequest = new NextRequest('http://localhost:3000/api/billing/generate-invoice-storage', {
    method: 'POST'
  });

  const callRoute = () => POST(mockRequest, { params: Promise.resolve({}) });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockAuth.mockResolvedValue({ user: mockUser });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should return 401 when the user is not authenticated', async () => {
    mockAuth.mockResolvedValue(null);

    const response = await callRoute();
    const data = await response.json();

    expect(response.status).toBe(401);
    expect(data.error).toBe('Unauthorized');
    expect(mockCreateDatabaseService).not.toHaveBeenCalled();
  });

  it('should generate and upload invoice successfully', async () => {
    // Mock database service
    const mockDb = {
      user: {
        findById: jest.fn().mockResolvedValue({
          id: 'user-123',
          name: 'Test User',
          email: 'test@example.com'
        })
      },
      subscription: {
        findByUserId: jest.fn().mockResolvedValue([{
          id: 'sub-123',
          plan: 'PRO',
          status: 'active'
        }]),
        update: jest.fn(),
        create: jest.fn()
      }
    };
    mockCreateDatabaseService.mockResolvedValue(mockDb as never);

    // Mock billing service
    const mockBillingService = {
      getProducts: jest.fn().mockResolvedValue([{
        priceId: 'price_pro',
        name: 'Pro Plan',
        amount: 12.00
      }]),
      checkConfiguration: jest.fn().mockResolvedValue({
        configured: true,
        connected: true
      }),
      listCustomer: jest.fn().mockResolvedValue([]),
      createCustomer: jest.fn().mockResolvedValue({ id: 'cus_123' }),
      createSubscription: jest.fn()
    };
    mockCreateBillingService.mockResolvedValue(mockBillingService as never);

    // Mock invoice service
    const mockInvoiceService = {
      generateInvoice: jest.fn().mockResolvedValue({
        html: '<html>Invoice HTML</html>',
        text: 'Invoice text',
        subject: 'Invoice Subject'
      }),
      checkConfiguration: jest.fn().mockResolvedValue({
        configured: true,
        connected: true
      })
    };
    mockCreateInvoiceService.mockResolvedValue(mockInvoiceService as never);

    // Mock storage service
    const mockStorageService = {
      uploadFile: jest.fn().mockResolvedValue('invoice.pdf'),
      getFileUrl: jest.fn().mockResolvedValue('https://example.com/invoice.pdf'),
      checkConfiguration: jest.fn().mockResolvedValue({
        configured: true,
        connected: true
      })
    };
    mockCreateStorageService.mockResolvedValue(mockStorageService as never);

    // Mock PDF service
    (pdfService.isAvailable as jest.Mock).mockResolvedValue(true);
    (pdfService.generateInvoicePDF as jest.Mock).mockResolvedValue(Buffer.from('PDF content'));

    // Set environment variable
    process.env.STRIPE_PRO_PRICE_ID = 'price_pro';

    const response = await callRoute();
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.invoiceNumber).toBeDefined();
    expect(data.planName).toBe('Pro Plan');
    expect(data.amount).toBe(12.00);
    expect(data.message).toBe('Invoice generated and stored successfully. Use the download button to access it.');
  });

  it('should return error when user not found', async () => {
    const mockDb = {
      user: {
        findById: jest.fn().mockResolvedValue(null)
      }
    };
    mockCreateDatabaseService.mockResolvedValue(mockDb as never);

    const response = await callRoute();
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.error).toBe('User not found');
  });

  it('should return error when invoice service not configured', async () => {
    const mockDb = {
      user: {
        findById: jest.fn().mockResolvedValue({
          id: 'user-123',
          name: 'Test User',
          email: 'test@example.com'
        })
      },
      subscription: {
        findByUserId: jest.fn().mockResolvedValue([{
          id: 'sub-123',
          plan: 'PRO',
          status: 'active'
        }])
      }
    };
    mockCreateDatabaseService.mockResolvedValue(mockDb as never);

    const mockBillingService = {
      getProducts: jest.fn().mockResolvedValue([{
        priceId: 'price_pro',
        name: 'Pro Plan',
        amount: 12.00
      }])
    };
    mockCreateBillingService.mockResolvedValue(mockBillingService as never);

    const mockInvoiceService = {
      checkConfiguration: jest.fn().mockResolvedValue({
        configured: false,
        connected: false
      })
    };
    mockCreateInvoiceService.mockResolvedValue(mockInvoiceService as never);

    process.env.STRIPE_PRO_PRICE_ID = 'price_pro';

    const response = await callRoute();
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data.error).toBe('Invoice service not configured or connected');
  });

  it('should return error when storage service not configured', async () => {
    const mockDb = {
      user: {
        findById: jest.fn().mockResolvedValue({
          id: 'user-123',
          name: 'Test User',
          email: 'test@example.com'
        })
      },
      subscription: {
        findByUserId: jest.fn().mockResolvedValue([{
          id: 'sub-123',
          plan: 'PRO',
          status: 'active'
        }])
      }
    };
    mockCreateDatabaseService.mockResolvedValue(mockDb as never);

    const mockBillingService = {
      getProducts: jest.fn().mockResolvedValue([{
        priceId: 'price_pro',
        name: 'Pro Plan',
        amount: 12.00
      }])
    };
    mockCreateBillingService.mockResolvedValue(mockBillingService as never);

    const mockInvoiceService = {
      generateInvoice: jest.fn().mockResolvedValue({
        html: '<html>Invoice HTML</html>',
        text: 'Invoice text',
        subject: 'Invoice Subject'
      }),
      checkConfiguration: jest.fn().mockResolvedValue({
        configured: true,
        connected: true
      })
    };
    mockCreateInvoiceService.mockResolvedValue(mockInvoiceService as never);

    const mockStorageService = {
      checkConfiguration: jest.fn().mockResolvedValue({
        configured: false,
        connected: false
      })
    };
    mockCreateStorageService.mockResolvedValue(mockStorageService as never);

    (pdfService.isAvailable as jest.Mock).mockResolvedValue(true);
    (pdfService.generateInvoicePDF as jest.Mock).mockResolvedValue(Buffer.from('PDF content'));

    process.env.STRIPE_PRO_PRICE_ID = 'price_pro';

    const response = await callRoute();
    const data = await response.json();

    expect(response.status).toBe(500);
    expect(data.error).toBe('Storage service not configured or connected');
  });
}); 