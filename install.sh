#!/bin/bash

echo "Installing Threads Post Scheduler POC..."
echo ""

# Check for Node.js
if ! command -v node &> /dev/null; then
    echo "Node.js is not installed. Please install Node.js 20+ first."
    exit 1
fi

echo " Node.js found: $(node --version)"

# Check for Podman
if ! command -v podman &> /dev/null; then
    echo "Podman is not installed. Install it to run MongoDB and Redis containers."
    echo "   On macOS: brew install podman"
    echo "   On Linux: See https://podman.io/getting-started/installation"
fi

# Install root dependencies
echo ""
echo "Installing root dependencies..."
npm install

# Install backend dependencies
echo ""
echo "Installing backend dependencies..."
cd apps/backend
npm install
cd ../..

# Install frontend dependencies
echo ""
echo "Installing frontend dependencies..."
cd apps/frontend
npm install
cd ../..

# Create backend .env file if it doesn't exist
if [ ! -f apps/backend/.env ]; then
    echo ""
    echo "Creating backend .env file..."
    (
        umask 077
        sed -e "s/^OPERATOR_PASSWORD=$/OPERATOR_PASSWORD=$(openssl rand -hex 12)/" \
            -e "s/^CREDENTIALS_KEY=$/CREDENTIALS_KEY=$(openssl rand -hex 32)/" apps/backend/.env.default > apps/backend/.env
    )
    echo " Created apps/backend/.env"
    echo "Sign in with the OPERATOR_PASSWORD from apps/backend/.env. Keep a copy of that file."
else
    echo " apps/backend/.env already exists"
fi

echo ""
echo " Installation complete!"
echo ""
echo "Next steps:"
echo "1. Check apps/backend/.env, and add your Threads accounts in the app later"
echo "2. Start MongoDB and Redis:"
echo "   podman-compose up -d mongodb redis"
echo "3. Start the backend API:"
echo "   npm run dev:backend"
echo "4. Start the worker (in a new terminal):"
echo "   npm run dev:worker"
echo "5. Start the frontend (in a new terminal):"
echo "   npm run dev:frontend"
echo ""
echo "Or use Turbopack to run all at once:"
echo "   npm run dev"
echo ""
echo "See SETUP.md for detailed instructions"
