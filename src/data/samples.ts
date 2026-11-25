export const SAMPLE_CLEAN_DATASETS = [
  {
    id: 'crm-leads',
    label: 'Messy CRM Leads (CSV)',
    description: 'Duplicate contacts, mixed date formats, inconsistent phone numbers & casing',
    data: `full_name,email,phone,company,signup_date,deal_value,city
  sarah JENKINS , Sarah.Jenkins@ACME.COM , (415) 555-0192 , acme corp , 03/14/2026 , $12,500 , san francisco
Sarah Jenkins,sarah.jenkins@acme.com,415.555.0192,Acme Corp.,2026-03-14,12500,San Francisco
MARCUS CHEN,mchen@northstar.io,+1-212-555-0148,Northstar Logistics,March 18 2026,$8,400,NEW YORK
priya patel,priya.patel@veridian.co,,Veridian Labs,19-03-2026,4200,austin
David O'Connor , D.OCONNOR@KESTREL.AI , 312 555 0177 , Kestrel AI , 2026/03/21 , $19,000 , chicago
priya patel,PRIYA.PATEL@VERIDIAN.CO,,veridian labs,03/19/2026,$4,200,Austin
Elena Rostova,elena@solaris.eu,+44 20 7946 0958,Solaris Energy,24 Mar 2026,15600,london`,
  },
  {
    id: 'orders',
    label: 'E-Commerce Orders (CSV)',
    description: 'Broken currency strings, duplicate order rows, missing shipping statuses',
    data: `order_id,customer,order_date,amount,status,country
ORD-1041,  alex rivera , 11/02/2026 , USD 249.50 , SHIPPED , usa
ORD-1041,Alex Rivera,2026-11-02,$249.50,shipped,United States
ORD-1042,hannah kim,Nov 4 2026,120,delivered,US
ORD-1043,Liam Gallagher,05-11-2026,£89.99,,uk
ORD-1044,MEI LIN,2026/11/06,$1,140.00,Pending,canada
ORD-1045,carlos mendez,2026.11.08,310.25,shipped,Mexico`,
  },
  {
    id: 'customer-addresses',
    label: 'Customer Addresses (City/State/PIN)',
    description: 'Composite address strings containing street, city, state, and 6-digit PIN codes ready to split',
    data: `customer_id,customer_name,phone,address
CUST-101,Aarav Sharma,+91-98201-44210,"Flat 402, Sea Breeze Residency, Bandra West, Mumbai, Maharashtra 400050"
CUST-102,Ananya Chatterjee,+91-98300-71925,"24 Park Street, Near Allen Park, Kolkata, West Bengal - 700016"
CUST-103,Rohan Deshmukh,+91-98902-33184,"Plot 18, Kothrud Main Road, Pune, Maharashtra, PIN 411038"
CUST-104,Priya Nair,+91-94471-62019,"12/B MG Road, Ernakulam, Kochi, Kerala 682016"
CUST-105,Vikram Singh,+91-98111-50842,"House 77, Sector 14, Gurugram, Haryana - 122001"
CUST-106,Sneha Reddy,+91-98490-29104,"Road No. 12, Banjara Hills, Hyderabad, Telangana 500034"
CUST-107,Karthik Iyer,+91-98401-88321,"19 Indiranagar 100 Feet Rd, Bengaluru, Karnataka - 560038"`,
  },
];

export const SAMPLE_EXTRACT_INPUTS = [
  {
    id: 'invoices',
    label: 'Vendor Invoices & Emails',
    columns: ['Vendor', 'Invoice Number', 'Issue Date', 'Amount', 'Currency', 'Contact Email'],
    text: `From: billing@cloudscale.io
Subject: Invoice #CS-8842
Hi Ops Team, please remit $4,850.00 USD by Nov 30, 2026 (issued Nov 10, 2026) for Q4 compute cluster hosting.

---
Note from Apex Freight Logistics:
Invoice No. AF-2026-119 | Dated 12 Nov 2026 | Total Due: $1,920.50 | Reach accounts@apexfreight.com with remittance advice.

---
Quick receipt forwarded by Maya:
Meridian Design Studio — INV #MD-407 — Issued 2026-11-15 — Amount EUR 3,200 — billing@meridiandesign.eu`,
  },
  {
    id: 'contacts',
    label: 'Conference Business Cards',
    columns: ['Full Name', 'Job Title', 'Company', 'Email', 'Phone', 'Location'],
    text: `1) Dr. Jordan Vance, VP of Data Engineering at Helion Analytics. Reach me at j.vance@helionanalytics.com or +1 (650) 555-0134. Based in Palo Alto, CA.
2) Sofia Alvarez | Head of Revenue Ops, Stratos Retail | sofia@stratosretail.com | 512-555-0188 | Austin, TX
3) Kenji Takahashi - Principal Architect, Kintaro Cloud Systems (Tokyo). Email: ktakahashi@kintarocloud.jp, Tel: +81 3-5555-0199`,
  },
];
