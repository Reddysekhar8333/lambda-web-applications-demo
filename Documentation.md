# Serverless Task Manager — AWS Lambda Web Function

A lightweight, zero-dependency full-stack web application built on **AWS Lambda Web Functions (`AWS::Serverless::WebFunction`)**, **Node.js 24 (`node:http`)**, **HTML/Vanilla JavaScript**, and automated CI/CD via **GitHub Actions** and **AWS SAM**.

```AWS SAM (Serverless Application Model) is an open-source framework and shorthand syntax on top of AWS CloudFormation for building, testing, and deploying serverless applications on AWS.```

---

## Table of Contents

1. [Overview](#1-overview)
2. [Repository Structure](#2-repository-structure)
3. [Architecture & Communication Workflows](#3-architecture--communication-workflows)
4. [Data Storage & Retrieval Mechanism](#4-data-storage--retrieval-mechanism)
5. [Prerequisites](#5-prerequisites)
6. [Deployment Guide](#6-deployment-guide)
7. [Verification & Observability](#7-verification--observability)
8. [Teardown & Cleanup](#8-teardown--cleanup)
9. [Key Architectural Takeaways](#9-key-architectural-takeaways)
10. [Production Hardening Checklist](#10-production-hardening-checklist)

---

## 1. Overview

Traditional AWS Lambda Event Functions process single event payloads per invocation and require HTTP translation adapters (such as Mangum or API Gateway proxy wrappers) to serve web applications.

This project uses **AWS Lambda Web Functions**, which run a persistent, port-listening HTTP server (`AWS_LAMBDA_HTTP_ENDPOINT`) inside a Firecracker microVM. A single warm execution environment handles multiple concurrent HTTP requests simultaneously while billing only for active CPU execution time rather than idle network I/O wait time.

| Attribute | Specification |
| :--- | :--- |
| **Compute Resource** | `AWS::Serverless::WebFunction` |
| **Runtime & Architecture** | `nodejs24.x` (`arm64`) |
| **Web Server** | Native Node.js `node:http` module (zero third-party runtime dependencies) |
| **Frontend** | Single-page HTML5 / CSS3 / Vanilla JavaScript (`fetch` API) |
| **Endpoint & Auth** | Managed HTTPS Endpoint (`EndpointType: HomeRegion`, `AuthType: ApplicationManaged`) |
| **IaC & CI/CD** | AWS SAM (`template.yaml`) + GitHub Actions (`.github/workflows/deploy.yml`) |

---

## 2. Repository Structure

```text
lambda-web-demo/
├── .github/
│   └── workflows/
│       └── deploy.yml       # Automated build and deployment pipeline
├── app/
│   ├── server.mjs           # HTTP server, static file routing, and REST API endpoints
│   └── static/
│       └── index.html       # Client-side user interface
├── package.json             # Node.js ES module manifest ("type": "module")
├── template.yaml            # AWS SAM Infrastructure-as-Code definition
└── Documentation.md         # Project architecture and operational guide
```

---

## 3. Architecture & Communication Workflows

### 3.1 CI/CD Deployment Pipeline (`git push` to Live Endpoint)

```
+---------------+   git push (main)   +-------------------+
|   Developer   | ------------------> | GitHub Repository |
+---------------+                     +-------------------+
                                                |
                                        Triggers Workflow
                                                v
                                   +-------------------------+
                                   |  GitHub Actions Runner  |
                                   |  1. sam build           |
                                   |  2. sam deploy          |
                                   +-------------------------+
                                          |           |
                       Uploads .zip       |           |   Deploys ChangeSet
                       artifact           |           |
                                          v           v
                        +-------------------+       +--------------------+
                        |  Amazon S3 Bucket |       | AWS CloudFormation |
                        | (WebFunctionCode) |       |  (Stack Manager)   |
                        +-------------------+       +--------------------+
                                          \           /
                                           \         /
                                            v       v
                        +------------------------------------------------+
                        |          AWS Lambda Web Function               |
                        |  +------------------------------------------+  |
                        |  |   WebFunctionEndpoint (Managed HTTPS)    |  |
                        |  +------------------------------------------+  |
                        |                       |                        |
                        |                       v                        |
                        |  +------------------------------------------+  |
                        |  |    Immutable Code Revision (Snapshot)    |  |
                        |  +------------------------------------------+  |
                        |                       |                        |
                        |                       v                        |
                        |  +------------------------------------------+  |
                        |  |   Node.js 24 HTTP Server (server.mjs)    |  |
                        |  |   Bound to AWS_LAMBDA_HTTP_ENDPOINT      |  |
                        |  +------------------------------------------+  |
                        +------------------------------------------------+
```

**Pipeline Execution Flow:**
1. **Trigger:** Pushing changes to the `main` branch invokes `.github/workflows/deploy.yml`.
2. **Environment Provisioning:** GitHub Actions spins up an `ubuntu-latest` runner, installs the latest AWS SAM CLI, and configures AWS credentials via repository secrets.
3. **Packaging (`sam build`):** Bundles `app/server.mjs`, `app/static/index.html`, and `package.json` into a deployment artifact.
4. **Artifact Upload (`--resolve-s3`):** Uploads the packaged archive to a SAM-managed S3 bucket (`lambda-web-demo-*-WebFunctionCode`).
5. **Provisioning (`sam deploy`):** CloudFormation transforms `AWS::Serverless::WebFunction` into three resources:
   * **Web Function (`WebAppFunction`):** Top-level compute and runtime configuration.
   * **Revision:** Immutable deployment snapshot linked to the uploaded S3 artifact.
   * **Endpoint (`WebAppFunctionEndpoint`):** Public HTTPS URL routing incoming traffic to the active revision.

---

### 3.2 Runtime Request-Response Flow

```
+--------------+                                        +---------------------------+
| User Browser |                                        | Lambda Web Function       |
+--------------+                                        | (app/server.mjs)          |
       |                                                +---------------------------+
       |  1. GET /                                                   |
       | ----------------------------------------------------------> |
       |  2. 200 OK (text/html: index.html)                          |
       | <---------------------------------------------------------- |
       |                                                             |
       |  3. GET /api/tasks (Initial page load via fetch)            |
       | ----------------------------------------------------------> |
       |                                                             |--+ Reads `tasks`
       |  4. 200 OK (application/json: {"tasks": [...]})             |<-+ array in RAM
       | <---------------------------------------------------------- |
       |                                                             |
       |  5. POST /api/tasks (Body: {"title": "New Task"})           |
       | ----------------------------------------------------------> |
       |                                                             |--+ Appends item to
       |  6. 201 Created (application/json: newTask)                 |<-+ `tasks` in RAM
       | <---------------------------------------------------------- |
       |                                                             |
       |  7. GET /api/tasks (UI refresh)                             |
       | ----------------------------------------------------------> |
       |  8. 200 OK (Updated task list)                              |
       | <---------------------------------------------------------- |
```

---

## 4. Data Storage & Retrieval Mechanism

* **Storage Location:** Tasks are stored **in-memory** inside a module-scoped JavaScript array (`const tasks = [...]`) within the Node.js V8 heap of the active Lambda execution environment.
* **Retrieval Process:**
  1. Upon loading `index.html`, the browser invokes `loadTasks()`, issuing an asynchronous `GET /api/tasks` request.
  2. `app/server.mjs` routes the request, serializes the in-memory `tasks` array using `JSON.stringify({ tasks })`, and responds with HTTP `200 OK`.
  3. Submitting a new task invokes `createTask()`, sending a `POST /api/tasks` JSON payload. `server.mjs` parses the body, pushes the new task object to `tasks`, and returns HTTP `201 Created`, prompting the client to refresh the rendered list.
* **Persistence Lifecycle:**
  * **Warm Execution:** Because Web Functions serve multiple concurrent requests inside the same execution environment, state persists across requests while the microVM remains active.
  * **Cold Start / Scale-to-Zero:** When incoming traffic stops and AWS reclaims the idle microVM—or when a new revision is deployed—the V8 heap resets to its initial seed data.

---

## 5. Prerequisites

* An active **AWS Account** with permissions to create IAM users, CloudFormation stacks, S3 buckets, and Lambda Web Functions.
* A **GitHub Repository** hosting the project source code on the `main` branch.
* A target AWS region that supports native Lambda Web Functions (e.g., `us-east-1`).

---

## 6. Deployment Guide

### Step 1: Create AWS IAM Deployment Credentials
1. Open the **AWS Management Console** and navigate to **IAM** -> **Users** -> **Create user**.
2. Enter the username `github-actions-deploy` and click **Next**.
3. Select **Attach policies directly**, attach the required deployment permissions (e.g., `AdministratorAccess` for sandbox environments), and complete user creation.
4. Open the newly created user -> **Security credentials** tab -> **Create access key**.
5. Select **Third-party service** (or CLI) and securely copy both the **Access key ID** and **Secret access key**.

### Step 2: Configure GitHub Repository Secrets
1. Navigate to your GitHub repository -> **Settings** -> **Secrets and variables** -> **Actions**.
2. Click **New repository secret** and create the following two secrets:
   * `AWS_ACCESS_KEY_ID`: Paste your IAM Access Key ID.
   * `AWS_SECRET_ACCESS_KEY`: Paste your IAM Secret Access Key.

### Step 3: Verify Infrastructure & Workflow Files

**`package.json`**

**`template.yaml`**

**`.github/workflows/deploy.yml`**


### Step 4: Trigger Deployment & Access the Application
1. Commit and push all files to the `main` branch.
2. Open the **Actions** tab in GitHub and select the **Deploy Web Function to AWS Lambda** workflow run.
3. Once the job completes, expand the **Deploy SAM application** step and copy the `WebAppUrl` value under **Outputs** (e.g., `https://<id>.lambda-endpoint.us-east-1.on.aws/`).
4. Open the URL in any browser to access the live web application.

---

## 7. Verification & Observability

* **Lambda Console:** Open **AWS Lambda** (`us-east-1`) -> **Web functions** -> select `lambda-web-demo-WebAppFunction-*` to inspect active revisions, concurrency metrics, and endpoint configuration.
* **Application Logs:** Every `console.log()` and `console.error()` call in `app/server.mjs` streams automatically to **Amazon CloudWatch Logs** under `/aws/lambda/<function-name>`.

---

## 8. Teardown & Cleanup

To remove all provisioned AWS resources and avoid ongoing S3 storage charges:

1. **Empty SAM S3 Buckets:**
   * Open **Amazon S3** in `us-east-1`.
   * Select `lambda-web-demo-*-webfunctioncode-codebucket-*` and `aws-sam-cli-managed-default-samclisourcebucket-*`.
   * Click **Empty**, confirm with `permanently delete`, and wait until object count reaches `0`.
2. **Delete CloudFormation Stacks:**
   * Open **AWS CloudFormation** -> **Stacks**.
   * Delete `lambda-web-demo`, `lambda-web-demo-*-WebFunctionCode`, and `aws-sam-cli-managed-default` in that order.

---

## 9. Key Architectural Takeaways

* **Event Functions vs. Web Functions:** Event Functions require per-invocation event translation, whereas Web Functions run long-lived port-bound HTTP servers (`AWS_LAMBDA_HTTP_ENDPOINT`) with multi-concurrency and active-CPU billing.
* **CloudFormation Resource Type Immutability:** AWS CloudFormation identifies resources by Logical ID and forbids changing a resource's `Type` in place (`AWS::Serverless::Function` to `AWS::Serverless::WebFunction`). Migrating resource types requires deleting the existing stack or assigning a new Logical ID.
* **CloudFormation State & S3 Dependencies:** Infrastructure managed by CloudFormation should always be deleted through the CloudFormation stack rather than individual service consoles, and S3 buckets must be emptied before CloudFormation can delete them.
* **Zero-CLI Automated Delivery:** Combining GitHub Actions with `aws-actions/setup-sam` enables reproducible builds, S3 packaging, and CloudFormation deployments without local cloud tooling.

---

## 10. Production Hardening Checklist

* [ ] **Federated Authentication:** Replace static IAM access keys in GitHub Secrets with **GitHub OIDC (`iam:AssumeRoleWithWebIdentity`)** for short-lived, per-run credentials.
* [ ] **Least-Privilege IAM:** Scope the deployment role down from `AdministratorAccess` to specific CloudFormation, Lambda, S3, and IAM permissions.
* [ ] **Durable Persistence:** Replace the in-memory `tasks` array with **Amazon DynamoDB** (`@aws-sdk/client-dynamodb`) so task data survives scale-to-zero events and new deployments.
* [ ] **Canary Traffic Shifting:** Use Web Function revision traffic splitting to gradually roll out new revisions and enable instant rollbacks.

## Screenshots

### 1. Live Web Application UI
![Live Serverless Task Manager UI](https://github.com/Reddysekhar8333/lambda-web-applications-demo/blob/main/ScreenShorts/task-manager-api.png)

### 2. AWS Lambda Web Function Console
![AWS Lambda Web Function Dashboard](https://github.com/Reddysekhar8333/lambda-web-applications-demo/blob/main/ScreenShorts/cloud-formation-stacks.png)

### 3. GitHub Actions CI/CD Deployment Output
![GitHub Actions Successful Deployment](https://github.com/Reddysekhar8333/lambda-web-applications-demo/blob/main/ScreenShorts/cicd-pipeline.png)

### 4. AWS CloudFormation Stack Resources
![CloudFormation Stack Resources](https://github.com/Reddysekhar8333/lambda-web-applications-demo/blob/main/ScreenShorts/cloud-formation-stacks.png)
