import os
from dotenv import load_dotenv

load_dotenv()


class Config:
    SECRET_KEY = os.environ.get("FLASK_SECRET_KEY") or os.urandom(32)
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SECURE = os.environ.get("FLASK_ENV") == "production"
    SESSION_COOKIE_SAMESITE = "Lax"

    # AWS Configuration (credentials come from EC2 IAM Instance Role or AWS CLI profile)
    AWS_REGION = os.environ.get("AWS_REGION", "us-east-1")
    USE_LOCAL_MOCK = os.environ.get("USE_LOCAL_MOCK", "true").lower() == "true"

    DYNAMODB_USERS_TABLE = os.environ.get("DYNAMODB_USERS_TABLE", "FurnishFusion_Users")
    DYNAMODB_PRODUCTS_TABLE = os.environ.get("DYNAMODB_PRODUCTS_TABLE", "FurnishFusion_Products")
    DYNAMODB_CART_TABLE = os.environ.get("DYNAMODB_CART_TABLE", "FurnishFusion_Cart")
    DYNAMODB_ORDERS_TABLE = os.environ.get("DYNAMODB_ORDERS_TABLE", "FurnishFusion_Orders")

    S3_BUCKET_NAME = os.environ.get("S3_BUCKET_NAME", "")
    CLOUDFRONT_DOMAIN = os.environ.get("CLOUDFRONT_DOMAIN", "")
    SES_SENDER_EMAIL = os.environ.get("SES_SENDER_EMAIL", "")
    ORDER_LAMBDA_NAME = os.environ.get("ORDER_LAMBDA_NAME", "FurnishFusionOrderNotification")
    SNS_ORDER_TOPIC_ARN = os.environ.get("SNS_ORDER_TOPIC_ARN", "")
    SNS_SMS_ENABLED = os.environ.get("SNS_SMS_ENABLED", "true").lower() == "true"
    OWNER_EMAIL = os.environ.get("OWNER_EMAIL", "tippuabdulrehman84@gmail.com")
    SMTP_HOST = os.environ.get("SMTP_HOST", "smtp.gmail.com")
    SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
    SMTP_USER = os.environ.get("SMTP_USER", "")
    SMTP_PASS = os.environ.get("SMTP_PASS", "")
