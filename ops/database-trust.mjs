import { X509Certificate } from "node:crypto";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

const pem = process.env.DATABASE_SSL_CA;
if (!pem?.trim()) throw new Error("DATABASE_SSL_CA is required.");
const certificate = new X509Certificate(pem);
if (!certificate.ca)
  throw new Error("DATABASE_SSL_CA must be a CA certificate.");
setDefaultCACertificates([...getCACertificates("default"), pem]);
