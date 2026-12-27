import type { CardRecord } from '../types/catalog';
import {
  buildLabelTextLines,
  expandCardsByCopies,
  generateTsplForCards,
  generateZplForCards,
} from './labelExporters';
import type { LabelTemplateConfig } from './labelTemplates';

export type DirectProtocol = 'zpl' | 'tspl';
export type ConnectionTransport = 'webserial' | 'webusb' | 'dymo_local';

export interface ConnectedPrinterInfo {
  transport: ConnectionTransport;
  name: string;
  protocol: DirectProtocol | 'dymo_xml';
  vendorId?: number;
  productId?: number;
}

// Known USB Vendor IDs for popular thermal label printers
const KNOWN_PRINTER_USB_FILTERS: Array<{ vendorId: number }> = [
  { vendorId: 0x0a5f }, // Zebra Technologies
  { vendorId: 0x0922 }, // DYMO
  { vendorId: 0x04f9 }, // Brother
  { vendorId: 0x0fe6 }, // Rollo / ICS Advent thermal
  { vendorId: 0x1203 }, // TSC Auto ID
  { vendorId: 0x0483 }, // STMicro / Munbyn / Jadens / Nelko thermal
  { vendorId: 0x20d1 }, // Phomemo / Rongta
  { vendorId: 0x1fc9 }, // Munbyn / NXP USB thermal
];

interface WebSerialPortLike {
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  writable: WritableStream<Uint8Array> | null;
  getInfo?: () => { usbVendorId?: number; usbProductId?: number };
}

interface WebUsbDeviceLike {
  productName?: string;
  manufacturerName?: string;
  vendorId: number;
  productId: number;
  opened: boolean;
  configuration: {
    interfaces: Array<{
      interfaceNumber: number;
      alternate: {
        endpoints: Array<{
          endpointNumber: number;
          direction: 'in' | 'out';
          type: string;
        }>;
      };
    }>;
  } | null;
  open: () => Promise<void>;
  close: () => Promise<void>;
  selectConfiguration: (configValue: number) => Promise<void>;
  claimInterface: (interfaceNumber: number) => Promise<void>;
  transferOut: (endpointNumber: number, data: BufferSource) => Promise<{ status: string }>;
}

let activeSerialPort: WebSerialPortLike | null = null;
let activeUsbDevice: WebUsbDeviceLike | null = null;
let activeUsbEndpoint = 1;
let activeDymoPrinterName: string | null = null;

export function getPrinterBridgeCapabilities(): {
  webSerial: boolean;
  webUsb: boolean;
  isIframe: boolean;
} {
  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as Record<string, unknown>) : {};
  let isIframe = false;
  try {
    isIframe = typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    isIframe = true;
  }
  return {
    webSerial: Boolean(nav && 'serial' in nav),
    webUsb: Boolean(nav && 'usb' in nav),
    isIframe,
  };
}

export async function connectSerialThermalPrinter(
  protocol: DirectProtocol
): Promise<ConnectedPrinterInfo> {
  const nav = navigator as unknown as {
    serial?: { requestPort: () => Promise<WebSerialPortLike> };
  };
  if (!nav.serial) {
    throw new Error(
      'Web Serial is not supported in this browser. Use Chrome or Edge on desktop, or download the ZPL/TSPL or PDF file instead.'
    );
  }

  try {
    const port = await nav.serial.requestPort();
    await port.open({ baudRate: 9600 });
    activeSerialPort = port;
    const info = port.getInfo ? port.getInfo() : {};
    return {
      transport: 'webserial',
      name:
        info.usbVendorId === 0x0a5f
          ? 'Zebra Serial Thermal Printer'
          : `USB Serial Thermal Printer (${protocol.toUpperCase()})`,
      protocol,
      vendorId: info.usbVendorId,
      productId: info.usbProductId,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('NotAllowedError') || msg.includes('No port selected')) {
      throw new Error('Printer selection cancelled.');
    }
    if (msg.includes('permissions policy') || msg.includes('disallowed')) {
      throw new Error(
        'Direct Serial access is blocked in embedded preview frames. Open the app in its own browser tab or download the .zpl / .tspl / .pdf file.'
      );
    }
    throw new Error(msg || 'Could not open serial thermal printer.');
  }
}

export async function connectUsbThermalPrinter(
  protocol: DirectProtocol
): Promise<ConnectedPrinterInfo> {
  const nav = navigator as unknown as {
    usb?: {
      requestDevice: (opts: { filters: Array<{ vendorId: number }> }) => Promise<WebUsbDeviceLike>;
    };
  };
  if (!nav.usb) {
    throw new Error(
      'WebUSB is not supported in this browser. Use Chrome or Edge on desktop, or export Vector PDF / ZPL / TSPL.'
    );
  }

  try {
    const device = await nav.usb.requestDevice({ filters: KNOWN_PRINTER_USB_FILTERS });
    if (!device.opened) {
      await device.open();
    }
    if (!device.configuration) {
      await device.selectConfiguration(1);
    }

    let claimedInterface = 0;
    let outEp = 1;
    const ifaces = device.configuration?.interfaces || [];
    for (const iface of ifaces) {
      const bulkOut = iface.alternate.endpoints.find((e) => e.direction === 'out');
      if (bulkOut) {
        claimedInterface = iface.interfaceNumber;
        outEp = bulkOut.endpointNumber;
        break;
      }
    }

    await device.claimInterface(claimedInterface);
    activeUsbDevice = device;
    activeUsbEndpoint = outEp;

    return {
      transport: 'webusb',
      name:
        [device.manufacturerName, device.productName].filter(Boolean).join(' ') ||
        `USB Label Printer (${protocol.toUpperCase()})`,
      protocol,
      vendorId: device.vendorId,
      productId: device.productId,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('No device selected')) {
      throw new Error('USB printer selection cancelled.');
    }
    if (msg.includes('permissions policy') || msg.includes('disallowed')) {
      throw new Error(
        'Direct USB access is restricted inside embedded previews. Open in a full browser tab, or use Exact-Size Vector PDF / System Print.'
      );
    }
    throw new Error(msg || 'Could not connect to USB label printer.');
  }
}

/**
 * Probes the official local DYMO Connect Web Service (https://localhost:41951) if installed on the user's computer.
 */
export async function probeDymoLocalService(): Promise<ConnectedPrinterInfo> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3200);
  try {
    const res = await fetch('https://localhost:41951/DYMO/DLS/Printing/GetPrinters', {
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`DYMO Connect returned HTTP ${res.status}`);
    }
    const xml = await res.text();
    const nameMatch = xml.match(/<Name>([^<]+)<\/Name>/i);
    const printerName = nameMatch ? nameMatch[1].trim() : 'DYMO LabelWriter';
    activeDymoPrinterName = printerName;
    return {
      transport: 'dymo_local',
      name: printerName,
      protocol: 'dymo_xml',
    };
  } catch {
    throw new Error(
      'DYMO Connect local service (localhost:41951) was not detected. Make sure DYMO Connect is running on this computer, or use Exact-Size Vector PDF / System Print.'
    );
  } finally {
    window.clearTimeout(timer);
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildDymoLabelXml(card: CardRecord, config: LabelTemplateConfig): string {
  const lines = buildLabelTextLines(card, config);
  const headline = [lines.priceText, lines.conditionText].filter(Boolean).join('  ');
  const detail = [lines.setLine, lines.idText].filter(Boolean).join(' · ');

  return `<?xml version="1.0" encoding="utf-8"?>
<DieCutLabel Version="8.0" Units="twips">
  <PaperOrientation>Landscape</PaperOrientation>
  <Id>Small30336</Id>
  <ObjectInfo>
    <TextObject>
      <Name>HEADLINE</Name>
      <StyledText><Element><String>${escapeXml(headline)}</String></Element></StyledText>
    </TextObject>
    <Bounds X="120" Y="90" Width="2800" Height="360" />
  </ObjectInfo>
  <ObjectInfo>
    <TextObject>
      <Name>CARDNAME</Name>
      <StyledText><Element><String>${escapeXml(lines.nameText)}</String></Element></StyledText>
    </TextObject>
    <Bounds X="120" Y="440" Width="2800" Height="340" />
  </ObjectInfo>
  <ObjectInfo>
    <TextObject>
      <Name>META</Name>
      <StyledText><Element><String>${escapeXml(detail)}</String></Element></StyledText>
    </TextObject>
    <Bounds X="120" Y="780" Width="2800" Height="300" />
  </ObjectInfo>
</DieCutLabel>`;
}

export async function sendLabelsToConnectedPrinter(
  printer: ConnectedPrinterInfo,
  cards: CardRecord[],
  config: LabelTemplateConfig
): Promise<number> {
  const expanded = expandCardsByCopies(cards, config.copiesPerCard);
  if (expanded.length === 0) return 0;

  if (printer.transport === 'dymo_local') {
    const printerName = activeDymoPrinterName || printer.name;
    for (const card of expanded) {
      const labelXml = buildDymoLabelXml(card, config);
      const body = new URLSearchParams({
        printerName,
        printParamsXml: '',
        labelXml,
        labelSetXml: '',
      });
      const res = await fetch('https://localhost:41951/DYMO/DLS/Printing/PrintLabel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!res.ok) {
        throw new Error(`DYMO Connect failed printing ${card.id} (HTTP ${res.status}).`);
      }
    }
    return expanded.length;
  }

  const rawText =
    printer.protocol === 'tspl'
      ? generateTsplForCards(cards, config)
      : generateZplForCards(cards, config);
  const bytes = new TextEncoder().encode(rawText);

  if (printer.transport === 'webserial') {
    if (!activeSerialPort || !activeSerialPort.writable) {
      throw new Error('Serial printer is no longer connected. Please reconnect.');
    }
    const writer = activeSerialPort.writable.getWriter();
    try {
      await writer.write(bytes);
    } finally {
      writer.releaseLock();
    }
    return expanded.length;
  }

  if (printer.transport === 'webusb') {
    if (!activeUsbDevice || !activeUsbDevice.opened) {
      throw new Error('USB printer is no longer connected. Please reconnect.');
    }
    // Send in 4KB chunks for stable USB thermal buffers
    const chunkSize = 4096;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const slice = bytes.slice(offset, offset + chunkSize);
      await activeUsbDevice.transferOut(activeUsbEndpoint, slice);
    }
    return expanded.length;
  }

  throw new Error('Unsupported printer transport.');
}

export async function disconnectDirectPrinter(): Promise<void> {
  try {
    if (activeSerialPort) {
      await activeSerialPort.close();
      activeSerialPort = null;
    }
  } catch {
    activeSerialPort = null;
  }
  try {
    if (activeUsbDevice) {
      await activeUsbDevice.close();
      activeUsbDevice = null;
    }
  } catch {
    activeUsbDevice = null;
  }
  activeDymoPrinterName = null;
}
