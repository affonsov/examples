---
name: Valkey Message Queue with Amazon ElastiCache and Next.js
slug: aws-message-queue-elasticache
description: Learn to use Amazon ElastiCache with Next.js API Routes for reliable message queue processing using streams.
framework: Next.js
css: Tailwind
type: Starter
deployUrl: https://vercel.com/new/clone?repository-url=https://github.com/vercel/examples/tree/main/solutions/aws-message-queue-elasticache&project-name=aws-message-queue-elasticache&repository-name=aws-message-queue-elasticache&demo-title=Valkey%20Message%20Queue%20with%20Amazon%20ElastiCache%20and%20Next.js&env=AWS_ROLE_ARN,AWS_REGION,ELASTICACHE_ENDPOINT,ELASTICACHE_CACHE_NAME,ELASTICACHE_USER&envDescription=Connection%20details%20for%20your%20Amazon%20ElastiCache%20Serverless%20cache
demoUrl: https://aws-message-queue-elasticache.vercel.app
---

# Next.js + Amazon ElastiCache Message Queue

This is an example of a Next.js application using Amazon ElastiCache for implementing a reliable message queue with streams. The template demonstrates a contact form processor where messages are queued, consumed, and acknowledged using Valkey's streaming capabilities.

## How to Use

This template demonstrates the code pattern for implementing message queues with Valkey streams. It connects to Amazon ElastiCache Serverless for Valkey over its public endpoint, using IAM authentication and Vercel's OIDC federation, so no passwords or long-lived access keys are stored.

### Local Development

Execute [`create-next-app`](https://github.com/vercel/next.js/tree/canary/packages/create-next-app) with [pnpm](https://pnpm.io/installation) to bootstrap the example:

```bash
pnpm create next-app --example https://github.com/vercel/examples/tree/main/solutions/aws-message-queue-elasticache
```

**Run Valkey locally:**

Using Docker:

```bash
docker run -d -p 127.0.0.1:6379:6379 valkey/valkey:latest
```

Or install Valkey directly following the [official installation guide](https://valkey.io/topics/installation/).

**Configure environment:**

Create an `.env.local` file. When `ELASTICACHE_ENDPOINT` is not set, the app connects to a plain local Valkey server without TLS or IAM:

```bash
VALKEY_ENDPOINT=localhost:6379
```

**Start the development server:**

```bash
pnpm dev
```

Visit <http://localhost:3000> to see the application.

### Production Deployment with Amazon ElastiCache

In production the app connects to an [Amazon ElastiCache Serverless](https://aws.amazon.com/elasticache/serverless/) for Valkey cache through its [public endpoint](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/connecting-public-endpoint.html). No VPC peering, PrivateLink or Vercel Secure Compute is needed. Connections use TLS and IAM authentication:

1. At runtime the function exchanges its Vercel [OIDC](https://vercel.com/docs/oidc/aws) token for temporary AWS credentials by assuming `AWS_ROLE_ARN`.
2. The [Valkey GLIDE](https://github.com/valkey-io/valkey-glide) client uses those credentials to sign an IAM authentication token for the cache. An IAM token is valid for 15 minutes, so GLIDE signs a new one every 5 minutes, asking for fresh credentials each time. If a renewal fails, GLIDE keeps the last valid token, and open connections are not affected.

The code is in [`lib/valkey.ts`](lib/valkey.ts).

A public endpoint can be reached from the internet. What protects it is that every connection must use TLS and pass IAM authentication, which only the role below can satisfy. If you prefer a private endpoint, see the [Vercel Secure Compute documentation](https://vercel.com/docs/connectivity/secure-compute) (Enterprise).

#### Environment variables

When `ELASTICACHE_ENDPOINT` is set, the app uses ElastiCache and the other variables below are required, except `ELASTICACHE_PORT`.

| Variable                 | Required | Description                                                                          |
| ------------------------ | -------- | ------------------------------------------------------------------------------------ |
| `AWS_ROLE_ARN`           | Yes      | IAM role the function assumes through Vercel OIDC                                    |
| `AWS_REGION`             | Yes      | AWS Region of the cache. Set it explicitly: Vercel otherwise sets it to the region the function runs in, which can differ from the cache's region. |
| `ELASTICACHE_ENDPOINT`   | Yes      | Public endpoint host name of the cache, without the port                             |
| `ELASTICACHE_PORT`       | No       | Port of the endpoint (defaults to `6379`)                                            |
| `ELASTICACHE_CACHE_NAME` | Yes      | Name of the serverless cache, used to sign IAM authentication tokens                 |
| `ELASTICACHE_USER`       | Yes      | Name of the IAM-enabled ElastiCache user the app authenticates as, for example `default.iam-user` |

When you add Amazon ElastiCache to a Vercel project from the Vercel Marketplace, Vercel sets these variables for you.

#### Set it up yourself

If you create the cache yourself instead of using the Marketplace:

1. In your AWS account, create an ElastiCache Serverless for Valkey cache (Valkey 9) with the public endpoint enabled. Attach a user group that contains only IAM-enabled users. An IAM-enabled user needs the same value as its user name and user ID. AWS's `default.iam-user` and `default.iam-user-group` are the simplest option. Use that user name for `ELASTICACHE_USER`.
2. Add Vercel as an OIDC identity provider in IAM, using the **Team** provider URL (`https://oidc.vercel.com/<TEAM_SLUG>`) and audience (`https://vercel.com/<TEAM_SLUG>`) from [Vercel's OIDC guide for AWS](https://vercel.com/docs/oidc/aws). The trust policy below assumes the Team issuer mode; for Global mode, use the Global provider URL and condition keys from that guide.
3. Create an IAM role with a trust policy that only your project can use. Replace the placeholders; the `sub` condition names your team, project and environment:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": {
           "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/oidc.vercel.com/<TEAM_SLUG>"
         },
         "Action": "sts:AssumeRoleWithWebIdentity",
         "Condition": {
           "StringEquals": {
             "oidc.vercel.com/<TEAM_SLUG>:aud": "https://vercel.com/<TEAM_SLUG>",
             "oidc.vercel.com/<TEAM_SLUG>:sub": "owner:<TEAM_SLUG>:project:<PROJECT_NAME>:environment:production"
           }
         }
       }
     ]
   }
   ```

   To also allow preview deployments of the same project, keep `aud` under `StringEquals` and list each allowed environment for `sub`:

   ```json
   "Condition": {
     "StringEquals": {
       "oidc.vercel.com/<TEAM_SLUG>:aud": "https://vercel.com/<TEAM_SLUG>",
       "oidc.vercel.com/<TEAM_SLUG>:sub": [
         "owner:<TEAM_SLUG>:project:<PROJECT_NAME>:environment:production",
         "owner:<TEAM_SLUG>:project:<PROJECT_NAME>:environment:preview"
       ]
     }
   }
   ```

   Do not use `project:*`, which lets every project in the team assume the role.

4. Attach a policy that allows `elasticache:Connect` on only your cache and your user (do not use `*`):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "elasticache:Connect",
         "Resource": [
           "arn:aws:elasticache:<REGION>:<ACCOUNT_ID>:serverlesscache:<CACHE_NAME>",
           "arn:aws:elasticache:<REGION>:<ACCOUNT_ID>:user:<USER_NAME>"
         ]
       }
     ]
   }
   ```

5. Set the environment variables above in your Vercel project, then deploy.

<!-- TODO: add the Marketplace `products` parameter to the Deploy button URL once the ElastiCache product slug is known. -->

## How It Works

> **⚠️ Note:** This demo does not include authentication. In production, add authentication middleware to protect the API endpoints from unauthorized access.

This template demonstrates a reliable serverless message queue workflow:

1. **Producer**: A visitor submits a contact form, and the message is immediately written to a Valkey stream
2. **Consumer**: A reviewer opens the processing view, which reads the next unhandled message from the consumer group
3. **Acknowledgment**: When the reviewer confirms, the app acknowledges the message and removes it from the pending list

**Key Features:**

- Single consumer group prevents message duplication
- Message acknowledgment ensures reliable processing
- Automatic reclaim of messages idle longer than 60 seconds (prevents stuck messages)
- Refreshing the page won't cause duplicate processing
- Demonstrates how Amazon ElastiCache Streams support reliable serverless workflows

## API Endpoints

The application provides a single API route (`/api/messages`) with three HTTP methods demonstrating the message queue pattern:

### Message Operations

- `POST /api/messages` - Add a new message to the queue (contact form submission)
- `GET /api/messages` - Read the next unprocessed message from the consumer group (auto-claims messages idle for >60 seconds)
- `DELETE /api/messages?messageId=<id>` - Acknowledge and remove a message from the pending list

## Testing

**Important Notes:**

- Consumer groups track which messages have been delivered. Once a message is consumed (via GET), it moves to the Pending Entries List (PEL) and won't appear in subsequent GET requests until acknowledged.
- The `streamMessageId` returned by GET is Valkey's unique stream entry ID and **must be used** for the DELETE operation.
- Always complete the full flow: POST → GET → DELETE.

### Complete Message Flow Example

**1. Produce Message (Add to Queue)**

```bash
curl -X POST http://localhost:3000/api/messages \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Test User",
    "email": "test@example.com",
    "message": "Hello from local dev!"
  }'
```

Response:

```json
{
  "streamMessageId": "1764009314892-0",
  "timestamp": "2024-11-24T18:35:14.890Z"
}
```

**2. Consume Message (Read from Queue)**

```bash
curl http://localhost:3000/api/messages
```

Response with message:

```json
{
  "message": {
    "streamMessageId": "1764009314892-0",
    "name": "Test User",
    "email": "test@example.com",
    "message": "Hello from local dev!",
    "timestamp": "2024-11-24T18:35:14.890Z",
    "claimed": true
  }
}
```

Response when queue is empty:

```json
{ "message": null }
```

**Note**: The `claimed` field indicates whether this message was recovered from the Pending Entries List (a previously delivered but unacknowledged message). Messages idle for more than 60 seconds are automatically reclaimed.

**3. Acknowledge Message (Mark as Processed)**

**Critical**: Use the `streamMessageId` from step 2 for the DELETE operation:

```bash
curl -X DELETE "http://localhost:3000/api/messages?messageId=1764009314892-0"
```

Response:

```json
{ "success": true }
```

### User Interface Flow

This template consists of two UI views that demonstrate the complete message queue workflow:

#### Submitting Messages (`/`)

The home page features a contact form where visitors can submit their name, email, and message. Upon submission, the message is immediately added to the Valkey stream and a confirmation is displayed.

![Message Submission Form](./images/message-submission.png)

#### Processing Messages (`/process`)

The processing view allows reviewers to consume and acknowledge messages from the queue. The page loads the messages on page load and displays:

- Message details (name, email, message content)
- Timestamp when the message was submitted
- A warning banner if the message was recovered from the pending entries list

![Displayed Message](./images/message-view.png)

Clicking **Acknowledge** confirms the message and removes it from the queue. A success
message appears with a **Next Message** button to load the next message in the queue.

![Message Acknowledgement](./images/next-message.png)

When the queue is empty, a "No message to process" indicator appears.

![Empty Mailbox](./images/empty-mailbox.png)

### Troubleshooting

**Message Recovery**: If you GET a message but don't DELETE (acknowledge) it, the message stays in the Pending Entries List. After 60 seconds of idle time, subsequent GET requests will **automatically reclaim** that message (indicated by `"claimed": true` in the response). This is a reliability feature that handles consumer failures.

**For clean testing**, if you want to reset and start fresh:

```bash
# Access your Valkey instance
docker exec -it <container_id> valkey-cli

# Delete the entire stream (removes consumer group too)
DEL contact-messages

# Or just delete the consumer group
XGROUP DESTROY contact-messages contact-processors

# The consumer group will be recreated automatically on next GET
```

**Checking Pending Messages**: To see what's currently in the Pending Entries List:

```bash
# Access Valkey
docker exec -it <container_id> valkey-cli

# View pending messages
XPENDING contact-messages contact-processors

# View all messages in the stream
XRANGE contact-messages - +
```
