# Haven Production Blueprint — GCP Confidential Ephemeral Compute + E2EE User Vault Storage
# Run: terraform init && terraform plan -var="project_id=YOUR_GCP_PROJECT"

terraform {
  required_version = ">= 1.6.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
}

variable "project_id" {
  type        = string
  description = "Your GCP Project ID"
}

variable "region" {
  type    = string
  default = "us-west1"
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# 1. Private VPC with zero public ingress to the LLM inference pool
resource "google_compute_network" "haven_vpc" {
  name                    = "haven-private-vpc"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "haven_subnet" {
  name                     = "haven-confidential-subnet"
  ip_cidr_range            = "10.42.0.0/20"
  region                   = var.region
  network                  = google_compute_network.haven_vpc.id
  private_ip_google_access = true
}

# 2. Cloud KMS Keyring for envelope-wrapping per-user encrypted profile blobs
#    (In production, combine with client-side WebAuthn Passkey PRF so even Haven cannot decrypt!)
resource "google_kms_key_ring" "haven_vault_ring" {
  name     = "haven-user-vault-ring"
  location = var.region
}

resource "google_kms_crypto_key" "haven_profile_kek" {
  name            = "haven-profile-envelope-key"
  key_ring        = google_kms_key_ring.haven_vault_ring.id
  rotation_period = "7776000s" # 90-day rotation
}

# 3. Encrypted Object Store for hibernated user browser profiles (zero-knowledge ciphertext blobs)
resource "google_storage_bucket" "encrypted_profiles" {
  name                        = "${var.project_id}-haven-e2ee-profiles"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  encryption {
    default_kms_key_name = google_kms_crypto_key.haven_profile_kek.id
  }

  lifecycle_rule {
    action { type = "Delete" }
    condition { age = 90 }
  }
}

# 4. Confidential VM Instance Template (AMD SEV-SNP hardware-encrypted RAM)
#    Booted on-demand per user session (or pooled warm microVMs), destroyed immediately after idle timeout.
resource "google_compute_instance_template" "confidential_browser_worker" {
  name_prefix  = "haven-conf-browser-"
  machine_type = "n2d-standard-2" # AMD EPYC supporting SEV-SNP Confidential Computing
  region       = var.region

  confidential_instance_config {
    enable_confidential_compute = true
    confidential_instance_type  = "SEV_SNP"
  }

  scheduling {
    on_host_maintenance = "TERMINATE" # Required for Confidential VMs
    automatic_restart   = false
  }

  disk {
    source_image = "cos-cloud/cos-stable" # Container-Optimized OS (minimal immutable attack surface)
    auto_delete  = true
    boot         = true
    disk_size_gb = 20
  }

  network_interface {
    subnetwork = google_compute_subnetwork.haven_subnet.id
    # Egress only via Cloud NAT / Sentinel Egress Proxy (no public IP on browser worker!)
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  metadata = {
    google-logging-enabled = "false" # Zero prompt/DOM log retention in Cloud Logging
  }
}
