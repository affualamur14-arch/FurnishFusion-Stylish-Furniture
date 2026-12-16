# FurnishFusion – Stylish Furniture Marketplace (Flask + AWS Edition)

This directory contains the Python Flask + Boto3 backend and AWS Infrastructure-as-Code scripts complementing the live FurnishFusion web application.

## Local Testing (Without AWS Credentials)

```bash
cd aws-flask-deploy
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
USE_LOCAL_MOCK=true python app.py
```

Verify health endpoint:
```bash
curl http://localhost:5000/health
```

## Production Run via Gunicorn

```bash
gunicorn --workers 4 --bind 0.0.0.0:8000 app:app
```

See `infrastructure/deployment_guide.md` for full AWS provisioning steps.
