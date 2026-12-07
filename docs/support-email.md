# Support email configuration

Set `SUPPORT_FROM_EMAIL` on the documentation Worker to the sender address verified for the SendGrid account associated with `SENDGRID_API_KEY`. This is the From address for both staff alerts and customer ticket updates.

Set `DOCS_ORIGIN` to the public HTTPS portal origin for ticket links. The scheduled notification drain authenticates using `CRON_SECRET`. Owners manage recipient preferences in the portal under **Support settings**.
