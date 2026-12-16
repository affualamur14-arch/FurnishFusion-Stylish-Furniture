from flask import Flask, jsonify
from flask_wtf.csrf import CSRFProtect
from config import Config
from routes.auth import auth_bp
from routes.products import products_bp
from routes.cart import cart_bp
from routes.checkout import checkout_bp
from routes.orders import orders_bp
from routes.profile import profile_bp
from routes.delivery import delivery_bp

csrf = CSRFProtect()


def create_app() -> Flask:
    app = Flask(__name__)
    app.config.from_object(Config)
    csrf.init_app(app)

    app.register_blueprint(products_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(cart_bp)
    app.register_blueprint(checkout_bp)
    app.register_blueprint(orders_bp)
    app.register_blueprint(profile_bp)
    app.register_blueprint(delivery_bp)

    @app.get("/health")
    def health():
        return jsonify({"status": "ok", "service": "FurnishFusion-Flask", "currency": "INR"}), 200

    return app


app = create_app()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=Config.USE_LOCAL_MOCK)
